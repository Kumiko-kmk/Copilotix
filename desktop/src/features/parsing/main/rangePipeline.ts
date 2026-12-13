import { mkdir, realpath, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type PQueue from 'p-queue'
import extract from 'extract-zip'
import type { CopilotixTask } from '@features/library/contract/documentTypes'
import type { TaskComputePort } from '@features/library/contract/taskCompute'
import type { Job, JobCheckpoint, JobRunnerResult } from '@platform/jobs/core/jobs'
import { ProgressReporter } from '@platform/jobs/main/progressReporter'
import { pageRanges, rangeCheckpoint, remoteRangeId } from '../core/pageRanges'
import { type BatchResult, ParserApiError, type ParserClient } from './parserClient'

interface Options {
  task: CopilotixTask
  job: Job
  signal: AbortSignal
  pages: number
  token: string
  batch?: string
  root: string
  client: ParserClient
  compute: TaskComputePort
  upload: PQueue
  download: PQueue
  extract: PQueue
  update(progress: number, checkpoint: JobCheckpoint): Promise<Job>
  publish(folder: string, checkpoint: JobCheckpoint): Promise<JobRunnerResult>
}

/** Always settle sibling I/O before removing its staging directory or falling back. */
async function settle(operations: Promise<unknown>[]): Promise<void> {
  const results = await Promise.allSettled(operations)
  for (const result of results) if (result.status === 'rejected') throw result.reason
}

/** A missing/contradictory range returns null. Credentials, network failures
 * and cancellation retain normal job error semantics; no extra submission. */
export async function runRangePipeline(options: Options): Promise<JobRunnerResult | null> {
  const { job, task, pages, signal, client, compute, token, root } = options
  if (!client.createRangeBatch || !compute.assembleParserRanges) return null
  if (!/^[a-z0-9-]{1,128}$/iu.test(job.id) || resolve(root) !== resolve(await realpath(task.outputDir), '.parsed.partial-' + job.id)) {
    throw new Error('无效的解析暂存目录')
  }
  const ids = pageRanges(pages).map((_, i) => remoteRangeId(task.id, i))
  if (!ids.length) return null
  const reporter = new ProgressReporter(options.update)
  let batch = options.batch
  const checkpoint = (stage: string): JobCheckpoint => ({
    ...job.checkpoint, stage, remoteBatchId: batch, remoteDataId: rangeCheckpoint(pages), remoteResultUrl: null
  })
  let initial: BatchResult | undefined
  signal.throwIfAborted()
  if (!batch) {
    const submitted = await client.createRangeBatch(task, pages, token, signal).catch((error: unknown) => {
      if (error instanceof ParserApiError && ['HTTP_400', 'HTTP_422'].includes(String(error.code))) return null
      throw error
    })
    if (!submitted || submitted.uploads.length !== ids.length || !ids.every(id => submitted.uploads.some(u => u.dataId === id))) return null
    batch = submitted.batchId
    await reporter.report(1, checkpoint('uploading'), true)
    await settle(submitted.uploads.map(target => options.upload.add(async () => {
      signal.throwIfAborted()
      await client.uploadFile(task.sourcePath, target.uploadUrl, undefined, signal)
    })))
  } else {
    initial = await client.getBatchResult(batch, token, signal).catch((error: unknown) => {
      if (error instanceof ParserApiError && ['HTTP_404', 'HTTP_410'].includes(String(error.code))) return undefined
      throw error
    })
    if (!initial || initial.batchId !== batch) return null
    if (initial.entries.some(e => e.dataId && ids.includes(e.dataId) && ['failed', 'waiting-file'].includes(e.state))) return null
  }
  const ready = (result: BatchResult): boolean => ids.every(id => result.entries.some(e => e.dataId === id && e.state === 'done'))
  signal.throwIfAborted()
  await rm(root, { recursive: true, force: true })
  await mkdir(root)
  // A completed part need not sit idle behind a slower sibling. Never use
  // an early response to authorize publication, and drain I/O before cleanup.
  const pending = new Map<string, Promise<void>>()
  const stage = (result: BatchResult): void => {
    if (result.batchId !== batch || signal.aborted) return
    for (const [index, id] of ids.entries()) {
      const matched = result.entries.filter(e => e.dataId === id)
      const entry = matched[0]
      if (pending.has(id) || matched.length !== 1 || entry?.state !== 'done' || !entry.fullZipUrl) continue
      const zip = join(root, 'result-' + index + '.zip')
      const url = entry.fullZipUrl
      const work = options.download.add(() => {
        signal.throwIfAborted()
        return client.downloadResult(url, zip, signal)
      }).then(() => options.extract.add(async () => {
        signal.throwIfAborted()
        await extractParserZip(zip, join(root, 'part-' + index), signal, 160 * 1024 * 1024)
      }))
      pending.set(id, work)
      void work.catch(() => undefined) // settled below even on cancellation
    }
  }
  let tail = Promise.resolve()
  const progress = (result: BatchResult): void => {
    stage(result)
    const ratio = ids.reduce((sum, id) => {
      const entry = result.entries.find(e => e.dataId === id)
      if (entry?.state === 'done') return sum + 1
      const p = entry?.progress
      return sum + (p && p.totalPages > 0 ? Math.min(1, p.extractedPages / p.totalPages) : 0)
    }, 0) / ids.length
    tail = tail.then(async () => { await reporter.report(10 + ratio * 30, checkpoint('polling')) }).catch(() => undefined)
  }
  try {
    if (initial) stage(initial)
    const result = initial && ready(initial) ? initial
      : await client.waitForBatch(batch, token, new Set(ids), progress, signal).finally(() => tail)
    signal.throwIfAborted()
    if (result.batchId !== batch) return null
    for (const id of ids) {
      const matched = result.entries.filter(e => e.dataId === id)
      if (matched.length !== 1 || matched[0]?.state !== 'done' || !matched[0].fullZipUrl) return null
    }
    stage(result)
    await reporter.report(42, checkpoint('downloading'), true)
    await settle([...pending.values()])
    signal.throwIfAborted()
    if (!await compute.assembleParserRanges(task.id, job.id, pages, signal)) return null
    signal.throwIfAborted()
    return await options.publish(join(root, 'joined'), checkpoint('downloading'))
  } finally {
    await Promise.allSettled(pending.values())
    await rm(root, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Parser results contain data only. Reject links before any content is published. */
export async function extractParserZip(zip: string, dir: string, signal: AbortSignal, budget = Number.MAX_SAFE_INTEGER): Promise<void> {
  await extract(zip, { dir, onEntry(entry) {
    signal.throwIfAborted()
    budget -= entry.uncompressedSize
    if (budget < 0 || ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000) {
      throw new Error('解析结果包含不支持的文件或超过容量限制')
    }
  } })
}
