import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({ created: vi.fn(), ended: vi.fn(), open: vi.fn(), close: vi.fn() }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: {},
  PDFWorker: class {
    destroyed = false
    constructor() { mock.created() }
    destroy() { this.destroyed = true; mock.ended() }
  },
  getDocument: mock.open
}))
import { acquirePdfDocument, openPdfTask } from '@platform/pdf/renderer/pdfDocumentCache'

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  mock.open.mockImplementation(() => ({ promise: Promise.resolve({}), destroy: mock.close }))
})
afterEach(async () => {
  await vi.runAllTimersAsync()
  vi.useRealTimers()
})

describe('PDF renderer resources', () => {
  it('shares a single worker across document leases and previews and only expires it when idle', async () => {
    const onProgress = vi.fn()
    const a = acquirePdfDocument('a', { onProgress })
    const b = acquirePdfDocument('a')
    const preview = openPdfTask({ data: new Uint8Array(3), stopAtErrors: true })
    expect(mock.created).toHaveBeenCalledTimes(1)
    expect(mock.open).toHaveBeenCalledTimes(2)
    expect(a.promise).toBe(b.promise)
    const listener = mock.open.mock.results[0]?.value.onProgress
    listener({ loaded: 1, total: 2 })
    a.release()
    a.release()
    listener({ loaded: 2, total: 2 })
    expect(onProgress).toHaveBeenCalledTimes(1)
    expect(mock.close).not.toHaveBeenCalled()
    b.release()
    await vi.advanceTimersByTimeAsync(6000)
    expect(mock.close).toHaveBeenCalledTimes(1)
    expect(mock.ended).not.toHaveBeenCalled()
    preview.close()
    preview.close()
    await vi.advanceTimersByTimeAsync(1100)
    const c = acquirePdfDocument('c')
    await vi.advanceTimersByTimeAsync(1000)
    expect(mock.created).toHaveBeenCalledTimes(1)
    expect(mock.ended).not.toHaveBeenCalled()
    c.release()
    await vi.advanceTimersByTimeAsync(1200)
    expect(mock.close).toHaveBeenCalledTimes(3)
    expect(mock.ended).toHaveBeenCalledTimes(1)
  })

  it('an old failed load cannot close a new reader with the same URL', async () => {
    let reject!: (error: Error) => void
    const promise = new Promise((_, fail) => { reject = fail })
    mock.open.mockReturnValueOnce({ promise, destroy: mock.close })
    mock.close.mockRejectedValueOnce(new Error('aborted'))
    const old = acquirePdfDocument('a')
    old.release()
    const current = acquirePdfDocument('a')
    reject(new Error('old'))
    await expect(old.promise).rejects.toThrow('old')
    await vi.advanceTimersByTimeAsync(6000)
    expect(mock.ended).not.toHaveBeenCalled()
    const again = acquirePdfDocument('a')
    expect(again.promise).toBe(current.promise)
    current.release()
    again.release()
    await vi.advanceTimersByTimeAsync(1200)
    expect(mock.close).toHaveBeenCalledTimes(2)
    expect(mock.ended).toHaveBeenCalledTimes(1)
  })

  it('does not leak a lease on synchronous setup failures or password challenges', async () => {
    mock.open.mockImplementationOnce(() => { throw Error('bad PDF') })
    expect(() => acquirePdfDocument('x')).toThrow('bad PDF')
    const onPassword = vi.fn()
    const next = acquirePdfDocument('x', { onPassword })
    mock.open.mock.results.at(-1)?.value.onPassword()
    expect(onPassword).toHaveBeenCalledTimes(1)
    next.release()
    await vi.advanceTimersByTimeAsync(1200)
    expect(mock.close).toHaveBeenCalledTimes(1)
    expect(mock.ended).toHaveBeenCalledTimes(1)
  })
})
