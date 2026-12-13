import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import archiver from 'archiver'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Job, JobRepositoryPort } from '@platform/jobs/core/jobs'
import type { TaskComputePort } from '@features/library/contract/taskCompute'
import { DEFAULT_SETTINGS } from '@features/settings/contract/defaultSettings'
import type { CopilotixTask } from '@features/library/contract/documentTypes'
import { ParseJobRunner } from '@features/parsing/main/parseJobRunner'
import { PathPolicy } from '@platform/files/runtime/pathPolicy'
import { ParserApiError, type BatchResult, type ParserClient } from '@features/parsing/main/parserClient'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('parse artifact pipeline concurrency', () => {
  it('bounds result downloads and normalization across resumed documents', async () => {
    const root = await mkdtemp(join(tmpdir(), 'copilotix-parse-pipeline-'))
    roots.push(root)
    const zip = await resultZip()
    const tasks = new Map<string, CopilotixTask>()
    const jobs: Job[] = []
    for (let index = 0; index < 4; index += 1) {
      const id = `00000000-0000-4000-8000-00000000000${index + 1}`
      const outputDir = join(root, id)
      await mkdir(outputDir, { recursive: true })
      await writeFile(join(outputDir, 'original.pdf'), '%PDF-1.4 fixture')
      // 0: the user kept the file name; 1: a PDF-metadata title the parsed title replaces.
      tasks.set(id, { ...task(id, outputDir), title: index === 0 ? 'original-file-name' : index === 1 ? 'Metadata title' : null })
      const parseJob = job(id, index)
      if (index === 1) parseJob.checkpoint = { ...parseJob.checkpoint, titleSource: 'pdf-metadata', provisionalTitle: 'Metadata title' }
      jobs.push(parseJob)
    }

    let activeDownloads = 0
    let peakDownloads = 0
    let activeNormalizations = 0
    let peakNormalizations = 0
    const metadataUpdates: string[] = []
    const parserClient: ParserClient = {
      verifyToken: async () => ({ ok: true, message: 'ok' }),
      createUploadBatch: async () => { throw new Error('fresh upload is not expected') },
      uploadFile: async () => { throw new Error('fresh upload is not expected') },
      getBatchResult: async (batchId) => {
        const dataId = batchId.replace('batch-', '')
        return { batchId, entries: [{ dataId, fileName: 'paper.pdf', state: 'done', fullZipUrl: `https://example.test/${dataId}.zip`, error: null, progress: null }] }
      },
      waitForBatch: async () => { throw new Error('completed checkpoints must not poll') },
      downloadResult: async (_url, destination) => {
        activeDownloads += 1
        peakDownloads = Math.max(peakDownloads, activeDownloads)
        await delay(15)
        await writeFile(destination, zip)
        activeDownloads -= 1
      }
    }
    const compute: TaskComputePort = {
      hashFile: async () => 'a'.repeat(64),
      importPdf: async () => ({ sha256: 'a'.repeat(64), size: 0 }),
      normalizeParserOutput: async () => {
        activeNormalizations += 1
        peakNormalizations = Math.max(peakNormalizations, activeNormalizations)
        await delay(15)
        activeNormalizations -= 1
        return { normalized: true, displayTitle: 'Extracted paper title', pageCount: 1 }
      },
      rebuildMappings: async () => undefined,
      openTranslationPlan: async () => { throw new Error('unused') },
      listTranslationWork: async () => { throw new Error('unused') },
      tryTranslationCache: async () => { throw new Error('unused') },
      applyTranslation: async () => { throw new Error('unused') },
      failTranslation: async () => { throw new Error('unused') },
      finalizeTranslation: async () => { throw new Error('unused') }
    }
    const readyBeforeTranslation = new Set<string>()
    const jobRepository = {
      list: async () => [],
      enqueue: async (input: { documentId: string }) => {
        expect(readyBeforeTranslation.has(input.documentId)).toBe(true)
        return job(input.documentId, 99)
      }
    } as unknown as JobRepositoryPort
    const runner = new ParseJobRunner({
      repository: {
        getTask: async (id: string) => tasks.get(id) ?? null,
        updateDocumentMetadata: async (id: string) => { metadataUpdates.push(id) }
      } as never,
      jobRepository,
      settingsService: { get: async () => ({ ...DEFAULT_SETTINGS, credentials: { ...DEFAULT_SETTINGS.credentials, parser: { state: 'valid' as const } } }) } as never,
      vault: { get: async () => 'token' } as never,
      parserClient,
      compute,
      pathPolicy: new PathPolicy(),
      onTextReady: id => { readyBeforeTranslation.add(id) },
      concurrency: { download: 1, extract: 1, normalize: 1 }
    })

    const results = await runner.runBatch({
      jobs,
      signal: new AbortController().signal,
      updateProgress: async (jobId, progress, checkpoint) => ({ ...jobs.find((candidate) => candidate.id === jobId)!, progress, checkpoint })
    })

    expect(results.every((result) => result.result?.status === 'succeeded')).toBe(true)
    expect(peakDownloads).toBe(1)
    expect(peakNormalizations).toBe(1)
    expect(metadataUpdates).not.toContain(jobs[0]!.documentId)
    expect(metadataUpdates).toContain(jobs[1]!.documentId)
    expect(metadataUpdates).toHaveLength(3)
  })
})

function task(id: string, outputDir: string): CopilotixTask {
  return {
    id,
    originalName: `${id}.pdf`,
    title: null,
    name: `${id}.pdf`,
    sourcePath: join(outputDir, 'original.pdf'),
    sourceHash: id,
    outputDir,
    status: 'parsing',
    progress: 10,
    translationProvider: 'qwen',
    remoteBatchId: `batch-${id}`,
    remoteDataId: id,
    remoteResultUrl: null,
    error: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  }
}

function job(documentId: string, index: number): Job {
  return {
    id: `10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    documentId,
    kind: 'parse',
    status: 'running',
    progress: 10,
    attempt: 0,
    maxAttempts: 5,
    priority: 0,
    payload: {},
    availableAt: '2026-01-01T00:00:00.000Z',
    leaseOwner: 'test',
    leaseExpiresAt: '2026-01-01T00:01:00.000Z',
    dependsOnJobId: null,
    checkpoint: { remoteBatchId: `batch-${documentId}`, remoteDataId: documentId },
    errorCode: null,
    errorMessage: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: null
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

async function resultZip(): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const archive = archiver('zip', { zlib: { level: 1 } })
    const output = new PassThrough()
    const chunks: Buffer[] = []
    output.on('data', (chunk: Buffer) => chunks.push(chunk))
    output.on('end', () => resolve(Buffer.concat(chunks)))
    output.on('error', reject)
    archive.on('error', reject)
    archive.pipe(output)
    archive.append('# fixture\n', { name: 'result/full.md' })
    void archive.finalize()
  })
}

describe('parallel parsing lifecycle', () => {
  async function setup() {
    const output = await mkdtemp(join(tmpdir(), 'copilotix-range-job-'))
    roots.push(output)
    const paper = task('00000000-0000-4000-8000-000000000002', output)
    await writeFile(paper.sourcePath, '%PDF-1.4 fixture')
    const parse = { ...job(paper.id, 0), checkpoint: { parallelParsing: true } as Job['checkpoint'] }
    const zip = await resultZip()
    const ranges = [0, 1].map(i => paper.id + '-part-' + i)
    const upload = (dataId: string) => ({ uploadUrl: 'https://example.test/put', taskId: dataId, dataId })
    const result = (batchId: string, ids: string[]): BatchResult => ({
      batchId, entries: ids.map(id => ({
        dataId: id, fileName: id, state: 'done', progress: null, error: null,
        fullZipUrl: 'https://example.test/' + id + '?secret=private'
      }))
    })
    const controller = new AbortController()
    const downloads: string[] = []
    const client: ParserClient = {
      createRangeBatch: vi.fn(async () => ({ batchId: 'parts', uploads: ranges.map(upload) })),
      createUploadBatch: vi.fn(async () => ({ batchId: 'complete', uploads: [upload(paper.id)] })),
      uploadFile: vi.fn(async () => undefined),
      getBatchResult: vi.fn(async () => result('parts', ranges)),
      waitForBatch: vi.fn<ParserClient['waitForBatch']>(async (id, _token, ids, update) => {
        const expected = Array.from(ids)
        update(result(id, expected.slice(0, 1)))
        await delay(12)
        if (id === 'parts') expect(downloads).toHaveLength(1)
        return result(id, expected)
      }),
      verifyToken: async () => ({ ok: true, message: 'ok' }),
      downloadResult: async (url, path) => {
        downloads.push(url)
        await writeFile(path, zip)
      }
    }
    const normalize = vi.fn(async () => ({ normalized: true, displayTitle: null, pageCount: 8 }))
    const compute = {
      parserRangeCount: vi.fn(async () => 8),
      assembleParserRanges: vi.fn(async () => true),
      normalizeParserOutput: normalize
    }
    const updateProgress = vi.fn(async (_id: string, progress: number, checkpoint: Job['checkpoint']) => ({ ...parse, progress, checkpoint }))
    const enqueue = vi.fn(async () => job(paper.id, 1))
    const runner = new ParseJobRunner({
      parserClient: client,
      repository: { getTask: async () => paper } as never,
      jobRepository: { list: async () => [], enqueue } as never,
      compute: compute as unknown as TaskComputePort,
      settingsService: { get: async () => DEFAULT_SETTINGS } as never,
      vault: { get: async () => 'test-token' } as never,
      pathPolicy: new PathPolicy()
    })
    const run = async () => {
      const [outcome] = await runner.runBatch({ jobs: [parse], signal: controller.signal, updateProgress })
      expect(JSON.stringify(updateProgress.mock.calls)).not.toContain('secret=private')
      expect(JSON.stringify(outcome)).not.toContain('secret=private')
      expect(await readdir(output)).toEqual(['original.pdf'])
      return outcome
    }
    return { client, compute, run, ranges, result, downloads, parse, controller, enqueue, updateProgress }
  }

  it.each([{}, { parallelParsing: false }, { parallelParsing: true, rangeFallback: true }])(
    'submits one whole PDF when the import did not request new ranges or already fell back', async checkpoint => {
      const { run, parse, client, compute } = await setup()
      parse.checkpoint = checkpoint
      expect((await run())?.result?.status).toBe('succeeded')
      expect(compute.parserRangeCount).not.toHaveBeenCalled()
      expect(client.createRangeBatch).not.toHaveBeenCalled()
      expect(client.uploadFile).toHaveBeenCalledOnce()
    })

  it('downloads the first ready result during polling and commits translation once', async () => {
    const { run, compute, enqueue, client, downloads, updateProgress } = await setup()
    const outcome = await run()
    expect(outcome?.error).toBeUndefined()
    expect(outcome?.result?.status).toBe('succeeded')
    expect(updateProgress.mock.calls[0]?.[2]).toMatchObject({ remoteDataId: 'ranges-v1-8', remoteBatchId: 'parts' })
    expect(client.createUploadBatch).not.toHaveBeenCalled()
    expect(client.uploadFile).toHaveBeenCalledTimes(2)
    expect(downloads).toHaveLength(2)
    expect(compute.assembleParserRanges).toHaveBeenCalledOnce()
    expect(compute.normalizeParserOutput).toHaveBeenCalledOnce()
    expect(enqueue).toHaveBeenCalledOnce()
  })

  it('resumes completed ranges from the batch without a new submission', async () => {
    const { run, parse, client, compute } = await setup()
    parse.checkpoint = { remoteDataId: 'ranges-v1-8', remoteBatchId: 'parts' }
    const outcome = await run()
    expect(outcome?.error).toBeUndefined()
    expect(outcome?.result?.status).toBe('succeeded')
    expect(client.getBatchResult).toHaveBeenCalledOnce()
    expect(client.createRangeBatch).not.toHaveBeenCalled()
    expect(client.createUploadBatch).not.toHaveBeenCalled()
    expect(client.waitForBatch).not.toHaveBeenCalled()
    expect(compute.parserRangeCount).not.toHaveBeenCalled()
  })

  it.each(['join', 'missing', 'duplicate', 'wrong batch', 'expired', 'unavailable'])('retains one whole-file fallback for %s', async scenario => {
    const { run, parse, client, compute, result, ranges, enqueue } = await setup()
    if (scenario === 'join') compute.assembleParserRanges.mockResolvedValue(false)
    else if (scenario === 'unavailable') compute.parserRangeCount.mockRejectedValue(new Error('no count'))
    else {
      parse.checkpoint = { remoteDataId: 'ranges-v1-8', remoteBatchId: 'parts' }
      if (scenario === 'expired') client.getBatchResult = async () => { throw new ParserApiError('expired', 'HTTP_410') }
      else if (scenario === 'missing') {
        const batch = result('parts', ranges)
        batch.entries[1]!.state = 'waiting-file'
        client.getBatchResult = async () => batch
      } else client.getBatchResult = async () => scenario === 'duplicate' ? result('parts', [...ranges, ranges[0]!]) : result('other', ranges)
    }
    const outcome = await run()
    expect(outcome?.error).toBeUndefined()
    expect(outcome?.result?.status).toBe('succeeded')
    expect(client.createUploadBatch).toHaveBeenCalledOnce()
    expect(compute.normalizeParserOutput).toHaveBeenCalledOnce()
    expect(enqueue).toHaveBeenCalledOnce()
  })

  it('drains siblings after a failed download without changing providers or starting a duplicate upload', async () => {
    const { run, client, compute, parse } = await setup()
    parse.checkpoint = { remoteDataId: 'ranges-v1-8', remoteBatchId: 'parts' }
    const download = client.downloadResult.bind(client)
    let completed = false
    client.downloadResult = async (url, path, signal) => {
      if (url.includes('-part-0')) throw new Error('download failed')
      await delay(15)
      await download(url, path, signal)
      completed = true
    }
    expect((await run())?.error).toBeDefined()
    expect(completed).toBe(true)
    expect(client.createUploadBatch).not.toHaveBeenCalled()
    expect(compute.normalizeParserOutput).not.toHaveBeenCalled()
  })

  it('never falls back or publishes on cancellation, even immediately after assembly', async () => {
    const { run, client, compute, controller } = await setup()
    compute.assembleParserRanges.mockImplementation(async () => { controller.abort(); return false })
    expect((await run())?.error).toBeDefined()
    expect(client.createUploadBatch).not.toHaveBeenCalled()
    expect(compute.normalizeParserOutput).not.toHaveBeenCalled()
  })

  it('rejects a staging name containing path components before submission', async () => {
    const { run, parse, client } = await setup()
    parse.id = '../paper'
    expect((await run())?.error).toBeDefined()
    expect(client.createRangeBatch).not.toHaveBeenCalled()
  })
})
