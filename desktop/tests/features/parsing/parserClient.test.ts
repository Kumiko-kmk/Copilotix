import { DEFAULT_SETTINGS } from '@features/settings/contract/defaultSettings'
import { getEventListeners } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { MAX_RESULT_ZIP_BYTES, OfficialParserClient, parserRequestSignal, type FileUploader } from '@features/parsing/main/parserClient'
import type { AppSettings } from '@features/settings/contract/settingsTypes'
import type { CopilotixTask } from '@features/library/contract/documentTypes'

type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

const settings: AppSettings = {
  ...DEFAULT_SETTINGS,
  outputRoot: 'C:\\output',
  formulaEnabled: true,
  tableEnabled: false,
  translationProvider: 'qwen',
  translationProviderOrder: ['qwen', 'deepseek', 'bing', 'transmart'],
  enabledTranslationProviders: ['qwen', 'deepseek', 'bing', 'transmart'],
  qwenBaseUrl: 'https://example.test/v1',
  qwenModel: 'qwen-mt-plus',
  deepseekBaseUrl: 'https://example.test/v1',
  deepseekModel: 'deepseek-chat',
  credentials: {
    parser: { state: 'valid' },
    qwen: { state: 'missing' },
    deepseek: { state: 'missing' }
  }
}

const task: CopilotixTask = {
  id: 'task-1',
  originalName: 'paper.pdf',
  title: null,
  name: 'Attention Is All You Need.pdf',
  sourcePath: 'C:\\paper.pdf',
  sourceHash: 'hash',
  outputDir: 'C:\\output\\paper',
  status: 'uploading',
  progress: 0,
  translationProvider: 'qwen',
  remoteBatchId: null,
  remoteDataId: null,
  remoteResultUrl: null,
  error: null,
  createdAt: '2026-08-28T00:00:00.000Z',
  updatedAt: '2026-08-28T00:00:00.000Z'
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
}

describe('OfficialParserClient', () => {
  it('requests official upload URLs with documented JSON fields', async () => {
    const fetcher = vi.fn<Fetcher>(async () => jsonResponse({
      code: 0,
      msg: 'ok',
      data: { batch_id: 'batch-1', file_urls: ['https://upload.example.test/signed?secret=value'] }
    }))
    const uploader: FileUploader = { upload: vi.fn(async () => undefined) }
    const client = new OfficialParserClient(fetcher, uploader)

    const submission = await client.createUploadBatch([task], settings, 'token-value')

    expect(submission).toEqual({
      batchId: 'batch-1',
      uploads: [{ taskId: 'task-1', dataId: 'task-1', uploadUrl: 'https://upload.example.test/signed?secret=value' }]
    })
    expect(fetcher).toHaveBeenCalledOnce()
    const [url, init] = fetcher.mock.calls[0]!
    expect(url).toBe('https://mineru.net/api/v4/file-urls/batch')
    expect(init?.method).toBe('POST')
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer token-value', 'Content-Type': 'application/json' })
    expect(JSON.parse(String(init?.body))).toEqual({
      files: [{ name: 'paper.pdf', data_id: 'task-1' }],
      model_version: 'vlm',
      enable_formula: true,
      enable_table: true
    })
  })

  it('submits one-based inclusive ranges with unchanged VLM, table and formula support', async () => {
    const fetcher = vi.fn<Fetcher>(async () => jsonResponse({
      code: 0, data: { batch_id: 'batch', file_urls: ['https://example.test/a', 'https://example.test/b', 'https://example.test/c'] }
    }))
    const client = new OfficialParserClient(fetcher, { upload: vi.fn() })
    const submission = await client.createRangeBatch(task, 15, 'token-value', new AbortController().signal)
    expect(submission.uploads.map(item => item.dataId)).toEqual(['task-1-part-0', 'task-1-part-1', 'task-1-part-2'])
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toEqual({
      model_version: 'vlm', enable_formula: true, enable_table: true,
      files: ['1-6', '5-11', '10-15'].map((page_ranges, i) => ({
        name: 'document-' + (i + 1) + '.pdf', data_id: submission.uploads[i]!.dataId, page_ranges
      }))
    })
    await expect(client.createRangeBatch(task, 7, 'token-value', new AbortController().signal)).rejects.toThrow()
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('delegates the raw upload without exposing credentials to the uploader', async () => {
    const upload = vi.fn(async () => undefined)
    const client = new OfficialParserClient(vi.fn(), { upload })
    await client.uploadFile('C:\\paper.pdf', 'https://upload.example.test/signed')
    expect(upload).toHaveBeenCalledWith('C:\\paper.pdf', 'https://upload.example.test/signed', undefined)
  })

  it('maps documented batch states and progress', async () => {
    const client = new OfficialParserClient(
      vi.fn(async () => jsonResponse({
        code: 0,
        msg: 'ok',
        data: {
          batch_id: 'batch-1',
          extract_result: [{
            data_id: 'task-1',
            file_name: 'paper.pdf',
            state: 'running',
            err_msg: '',
            extract_progress: { extracted_pages: 3, total_pages: 10 }
          }]
        }
      })),
      { upload: vi.fn() }
    )
    await expect(client.getBatchResult('batch-1', 'token')).resolves.toEqual({
      batchId: 'batch-1',
      entries: [{
        dataId: 'task-1',
        fileName: 'paper.pdf',
        state: 'running',
        fullZipUrl: null,
        error: null,
        progress: { extractedPages: 3, totalPages: 10 }
      }]
    })
  })

  it('treats task-not-found as a successful non-mutating token probe', async () => {
    const client = new OfficialParserClient(
      vi.fn(async () => jsonResponse({ code: -60012, msg: '找不到任务', trace_id: 'trace-1' })),
      { upload: vi.fn() }
    )
    await expect(client.verifyToken('token')).resolves.toEqual({
      ok: true,
      message: 'Token 验证成功',
      code: -60012,
      traceId: 'trace-1'
    })
  })

  it.each([
    ['A0202', 'Token 错误'],
    ['A0211', 'Token 已过期']
  ])('reports official token error %s', async (code, message) => {
    const client = new OfficialParserClient(
      vi.fn(async () => jsonResponse({ code, msg: message, trace_id: 'token-trace' })),
      { upload: vi.fn() }
    )
    await expect(client.verifyToken('invalid-token')).resolves.toEqual({
      ok: false,
      message,
      code,
      traceId: 'token-trace'
    })
  })

  it('rejects non-zero API codes even when HTTP is 200', async () => {
    const client = new OfficialParserClient(
      vi.fn(async () => jsonResponse({ code: -60005, msg: '文件大小超出限制', trace_id: 'trace-2' })),
      { upload: vi.fn() }
    )
    await expect(client.createUploadBatch([task], settings, 'token')).rejects.toThrow(/-60005.*trace_id=trace-2/)
  })

  it('accepts a ZIP response from the result CDN without Authorization', async () => {
    const fetcher = vi.fn<Fetcher>(async () => new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04])))
    const client = new OfficialParserClient(fetcher, { upload: vi.fn() })
    const root = await mkdtemp(join(tmpdir(), 'copilotix-result-'))
    try {
      const destination = join(root, 'result.zip.partial-job-1')
      await expect(client.downloadResult('https://cdn.example.test/result.zip', destination)).resolves.toBeUndefined()
      await expect(readFile(destination)).resolves.toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
    expect(fetcher.mock.calls[0]?.[1]?.headers).toBeUndefined()
  })

  it('never removes an existing file on a download collision', async () => {
    const fetcher = vi.fn<Fetcher>()
    const client = new OfficialParserClient(fetcher, { upload: vi.fn() })
    const root = await mkdtemp(join(tmpdir(), 'copilotix-result-existing-'))
    try {
      const destination = join(root, 'result.zip.partial-job')
      await writeFile(destination, 'existing')
      await expect(client.downloadResult('https://cdn.example.test/result.zip', destination)).rejects.toMatchObject({ code: 'EEXIST' })
      expect(fetcher).not.toHaveBeenCalled()
      expect(await readFile(destination, 'utf8')).toBe('existing')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('cleans a partial ZIP when the declared size is over the limit', async () => {
    const fetcher = vi.fn<Fetcher>(async () => new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
      headers: { 'Content-Length': String(MAX_RESULT_ZIP_BYTES + 1) }
    }))
    const client = new OfficialParserClient(fetcher, { upload: vi.fn() })
    const root = await mkdtemp(join(tmpdir(), 'copilotix-result-limit-'))
    try {
      const destination = join(root, 'result.zip.partial-job-1')
      await expect(client.downloadResult('https://cdn.example.test/result.zip', destination)).rejects.toThrow('大小限制')
      await expect(readFile(destination)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('cleans a partial ZIP when the download is aborted', async () => {
    const fetcher = vi.fn<Fetcher>(async () => new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04])))
    const client = new OfficialParserClient(fetcher, { upload: vi.fn() })
    const root = await mkdtemp(join(tmpdir(), 'copilotix-result-abort-'))
    const controller = new AbortController()
    controller.abort()
    try {
      const destination = join(root, 'result.zip.partial-job-1')
      await expect(client.downloadResult('https://cdn.example.test/result.zip', destination, controller.signal)).rejects.toThrow()
      await expect(readFile(destination)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('turns an unregistered waiting-file upload into a recoverable file failure', async () => {
    const fetcher = vi.fn<Fetcher>(async () => jsonResponse({
      code: 0,
      msg: 'ok',
      data: {
        batch_id: 'batch-stuck',
        extract_result: [{ data_id: 'task-1', file_name: 'paper.pdf', state: 'waiting-file' }]
      }
    }))
    const client = new OfficialParserClient(fetcher, { upload: vi.fn() }, {
      waitingFileTimeoutMs: 0,
      pollIntervalMs: 1,
      maxWaitMs: 100
    })
    const updates: Array<{ state: string; error: string | null }> = []

    const result = await client.waitForBatch('batch-stuck', 'token', new Set(['task-1']), (batch) => {
      updates.push({ state: batch.entries[0]!.state, error: batch.entries[0]!.error })
    })

    expect(result.entries[0]).toMatchObject({
      dataId: 'task-1',
      state: 'failed',
      error: 'Copilotix 未检测到已上传文件，请重试任务。'
    })
    expect(updates).toEqual([{ state: 'failed', error: 'Copilotix 未检测到已上传文件，请重试任务。' }])
  })
})

describe('parser cancellation and polling', () => {
  it('retains HTTP deadlines and forwards the job reason to active requests', async () => {
    const job = new AbortController()
    const first = parserRequestSignal(job.signal, 1)
    const second = parserRequestSignal(job.signal, 60_000)
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(first.aborted).toBe(true)
    expect(first.reason.name).toBe('TimeoutError')
    expect(job.signal.aborted).toBe(false)
    expect(second.aborted).toBe(false)
    job.abort(new Error('stopped'))
    expect(second.reason).toBe(job.signal.reason)
  })

  it('clears polling listeners on every tick and cancels without another HTTP request', async () => {
    const job = new AbortController()
    const request = vi.fn<Fetcher>(async () => jsonResponse({
      code: 0, msg: 'ok',
      data: { batch_id: 'batch', extract_result: [{ data_id: 'file', state: 'running' }] }
    }))
    const client = new OfficialParserClient(request, { upload: vi.fn() }, { pollIntervalMs: 1 })
    const counts: number[] = []
    const polling = client.waitForBatch('batch', 'token', new Set(['file']), () => {
      counts.push(getEventListeners(job.signal, 'abort').length)
      if (counts.length === 12) queueMicrotask(() => job.abort())
    }, job.signal)
    await expect(polling).rejects.toThrow('已取消')
    expect(counts).toEqual(Array(12).fill(0))
    expect(request).toHaveBeenCalledTimes(12)
    expect(getEventListeners(job.signal, 'abort')).toHaveLength(0)
  })
})
