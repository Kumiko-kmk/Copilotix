// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor, act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { acquirePdfDocument } from '../../../src/platform/pdf/renderer/pdfDocumentCache'
import { useMarkdownFigures } from '../../../src/features/reader/renderer/components/useMarkdownFigures'
import ReaderFigureSnapshot, { registerSavedFigureCrops, FIGURE_CACHE_BYTES, figureRegionCacheStats } from '../../../src/features/reader/renderer/components/ReaderFigureSnapshot'
import type { ReaderBlock, ReaderFigureGroup } from '@features/document/core'
import { beginFigureHandoff, offerSurface, takeSurface } from '../../../src/features/reader/renderer/components/figureHandoff'
import { ensureFigureArtifacts, forgetConfirmedCrops } from '../../../src/features/reader/renderer/useFigureArtifacts'

vi.mock('../../../src/platform/pdf/renderer/pdfDocumentCache', () => ({ acquirePdfDocument: vi.fn() }))
const group: ReaderFigureGroup = {
  id: 'figure', pageIndex: 0, pageSize: [612, 792], cropBox: [10, 20, 500, 700],
  mappingIds: ['a', 'caption'], assetSources: ['a.jpg'], captionMappingId: 'caption',
  fallbackLegendText: '', status: 'complete', reason: '', members: [],
  ownerBlockIndex: 0, captionBlockIndex: 1, memberBlockIndexes: [0, 1], captionMarkdown: 'Figure 1.'
}
let renderPdf: ReturnType<typeof vi.fn>
let release: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.clearAllMocks()
  forgetConfirmedCrops()
  renderPdf = vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() }))
  release = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({ drawImage: vi.fn() })) as unknown as HTMLCanvasElement['getContext'])
  vi.mocked(acquirePdfDocument).mockImplementation(() => ({
    promise: Promise.resolve({ getPage: async () => ({
      getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale }),
      render: renderPdf
    }) } as unknown as PDFDocumentProxy), release
  }))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('figure rendering lifecycle', () => {
  it('materializes a newly imported paper without mounting the reader and reuses validated crops', async () => {
    const png = Object.assign(new Blob(['png'], { type: 'image/png' }), {
      arrayBuffer: async () => new Uint8Array([112, 110, 103]).buffer
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(callback => callback(png))
    const persist = vi.fn(async (request: { figureId: string; pngBytes?: Uint8Array }) => ({
      imagePath: request.figureId === 'cached' || request.pngBytes ? 'images/figures/ready.png' : null,
      sourceRevision: 'a'.repeat(64)
    }))
    vi.stubGlobal('copilotix', { cacheDocumentFigure: persist })
    const result = await ensureFigureArtifacts('document', 'new-import.pdf', [group, { ...group, id: 'cached' }], new AbortController().signal)
    expect(result).toEqual({ available: 2, failed: 0 })
    expect(renderPdf).toHaveBeenCalledTimes(1)
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({ figureId: group.id, sourceRevision: 'a'.repeat(64), pngBytes: new Uint8Array([112, 110, 103]) }))
    expect(persist.mock.calls.filter(([request]) => request.figureId === 'cached')).toHaveLength(1)
    expect(release).toHaveBeenCalledOnce()
  })

  it('cancels archive materialization without persisting a late crop', async () => {
    let reject!: (error: Error) => void
    const cancel = vi.fn(() => reject(new Error('cancelled')))
    renderPdf.mockImplementationOnce(() => ({ promise: new Promise<void>((_resolve, fail) => { reject = fail }), cancel }))
    const persist = vi.fn(async () => ({ imagePath: null, sourceRevision: 'a'.repeat(64) }))
    vi.stubGlobal('copilotix', { cacheDocumentFigure: persist })
    const controller = new AbortController()
    const pending = ensureFigureArtifacts('document', 'cancel-archive.pdf', [group], controller.signal)
    const rejected = expect(pending).rejects.toThrow()
    await waitFor(() => expect(renderPdf).toHaveBeenCalledOnce())
    controller.abort()
    await rejected
    expect(cancel).toHaveBeenCalledOnce()
    expect(persist).toHaveBeenCalledOnce()
    expect(release).toHaveBeenCalled()
  })

  it.each(['ready', 'missing', 'stale', 'oversize'])('uses persisted full-size PNGs only when readable and current (%s)', async mode => {
    const url = 'saved-' + mode + '.pdf'
    const path = 'images/figures/figure-p1-000000000000000000000000.png'
    vi.stubGlobal('fetch', async () => ({ ok: true, blob: async () => new Blob(), json: async () => ({ figures: [{
      figureId: group.id, pageIndex: mode === 'stale' ? 2 : group.pageIndex, cropBox: group.cropBox, imagePath: path
    }] }) }))
    const close = vi.fn()
    const decode = vi.fn(async () => {
      if (mode === 'missing') throw Error('missing')
      return { width: mode === 'oversize' ? 9800 : 1800, height: 2200, close }
    })
    vi.stubGlobal('createImageBitmap', decode)
    registerSavedFigureCrops(url, 'copilotix-asset://test/')
    const ready = vi.fn()
    const view = render(<ReaderFigureSnapshot preRender pdfUrl={url} group={group} onRendered={vi.fn()} onStateChange={ready} />)
    await waitFor(() => expect(ready).toHaveBeenCalledWith('ready'))
    expect(decode).toHaveBeenCalledTimes(mode === 'stale' ? 0 : 1)
    expect(close).toHaveBeenCalledTimes(mode === 'ready' || mode === 'oversize' ? 1 : 0)
    if (mode === 'ready') {
      expect(renderPdf).not.toHaveBeenCalled()
      expect(view.container.querySelector('canvas')?.width).toBe(1800)
    } else {
      expect(renderPdf).toHaveBeenCalledOnce()
    }
  })

  it('changing a single crop does not strand its siblings or inherit stale status', () => {
    const blocks = [{ role: 'content', markdown: '' }, { role: 'content', markdown: '' }] as ReaderBlock[]
    const other = { ...group, id: 'other', ownerBlockIndex: 1 }
    const { result, rerender } = renderHook((groups: ReaderFigureGroup[]) => useMarkdownFigures(blocks, groups, 'paper.pdf'),
      { initialProps: [group, other] })
    act(() => {
      result.current.setFigureState(group.id, 'ready')
      result.current.setFigureState(other.id, 'ready')
    })
    expect(result.current.figuresSettled).toBe(true)
    rerender([{ ...group, status: 'ambiguous' }, other])
    expect(result.current.readyFigureIds).toEqual(new Set([other.id]))
    expect(result.current.figuresSettled).toBe(true)
    rerender([{ ...group, pageIndex: 5 }, other])
    expect(result.current.figuresSettled).toBe(false)
    act(() => result.current.setFigureState(group.id, 'ready'))
    expect(result.current.figuresSettled).toBe(true)
    rerender([{ ...group, pageIndex: 5, pageSize: [610, 960] }, other])
    expect(result.current.readyFigureIds).toEqual(new Set([other.id]))
    act(() => result.current.setFigureState(group.id, 'failed'))
    expect(result.current.figuresSettled).toBe(true)
  })

  it('pre-renders an offscreen figure without waiting for an intersection notification', async () => {
    const observe = vi.fn()
    vi.stubGlobal('IntersectionObserver', class {
      observe = observe
      disconnect = vi.fn()
    })
    const onStateChange = vi.fn()
    render(<ReaderFigureSnapshot preRender pdfUrl="prepared.pdf" group={group} onRendered={() => undefined} onStateChange={onStateChange} />)
    await waitFor(() => expect(onStateChange).toHaveBeenCalledWith('ready'))
    expect(observe).not.toHaveBeenCalled()
    expect(renderPdf).toHaveBeenCalledTimes(1)
  })

  it('does not start a PDF crop until it approaches the scroll viewport', async () => {
    let notify: IntersectionObserverCallback = () => undefined
    const disconnect = vi.fn()
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback) { notify = callback }
      observe = vi.fn()
      disconnect = disconnect
    })
    const onStateChange = vi.fn()
    const view = render(<ReaderFigureSnapshot pdfUrl="lazy.pdf" group={group} onRendered={() => undefined} onStateChange={onStateChange} />)
    expect(acquirePdfDocument).not.toHaveBeenCalled()
    expect(view.container.querySelector('[data-rendered="false"]')).not.toBeNull()
    act(() => notify([{ isIntersecting: true }] as IntersectionObserverEntry[], {} as IntersectionObserver))
    await waitFor(() => expect(onStateChange).toHaveBeenCalledWith('ready'))
    expect(disconnect).toHaveBeenCalled()
  })

  it('limits pre-render concurrency and removes an abandoned crop from the queue', async () => {
    const finish: Array<() => void> = []
    renderPdf.mockImplementation(() => ({
      promise: new Promise<void>(resolve => { finish.push(resolve) }), cancel: vi.fn()
    }))
    const state = vi.fn()
    const figures = (count: number) => <>{Array.from({ length: count }, (_, index) =>
      <ReaderFigureSnapshot key={index} preRender pdfUrl={'queue-' + index + '.pdf'} group={group}
        onRendered={() => undefined} onStateChange={state} />
    )}</>
    const view = render(figures(3))
    await waitFor(() => expect(renderPdf).toHaveBeenCalledTimes(2))
    view.rerender(figures(2))
    act(() => finish.forEach(resolve => resolve()))
    await waitFor(() => expect(state.mock.calls.filter(([value]) => value === 'ready')).toHaveLength(2))
    expect(renderPdf).toHaveBeenCalledTimes(2)
  })

  it('retains a retry action after a failed crop and can recover', async () => {
    renderPdf.mockImplementationOnce(() => ({ promise: Promise.reject(new Error('decode failed')), cancel: vi.fn() }))
    const state = vi.fn()
    const view = render(<ReaderFigureSnapshot pdfUrl="retry.pdf" group={group} onRendered={() => undefined} onStateChange={state} />)
    await waitFor(() => expect(state).toHaveBeenCalledWith('failed'))
    expect(view.container.querySelector('[data-failed="true"]')).not.toBeNull()
    fireEvent.click(view.getByText('重试整图'))
    await waitFor(() => expect(state).toHaveBeenCalledWith('ready'))
    expect(view.container.querySelector('[data-failed="true"]')).toBeNull()
    expect(renderPdf).toHaveBeenCalledTimes(2)
  })

  it('cancels an old document crop and never reports its late result as ready', async () => {
    let reject: (reason: Error) => void = () => undefined
    const cancel = vi.fn(() => reject(new Error('cancelled')))
    renderPdf.mockImplementationOnce(() => ({
      promise: new Promise<void>((_resolve, rejectPromise) => { reject = rejectPromise }), cancel
    }))
    const oldState = vi.fn(), nextState = vi.fn()
    const view = render(<ReaderFigureSnapshot pdfUrl="old.pdf" group={group} onRendered={() => undefined} onStateChange={oldState} />)
    await waitFor(() => expect(renderPdf).toHaveBeenCalled())
    view.rerender(<ReaderFigureSnapshot pdfUrl="new.pdf" group={group} onRendered={() => undefined} onStateChange={nextState} />)
    await waitFor(() => expect(nextState).toHaveBeenCalledWith('ready'))
    expect(cancel).toHaveBeenCalled()
    expect(oldState).not.toHaveBeenCalledWith('ready')
    expect(release).toHaveBeenCalled()
  })

  it('moves a large exact crop across panes without decoding a second time and frees it on exit', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(2400)
    const ready = vi.fn()
    const props = { pdfUrl: 'transfer.pdf', group, preRender: true, onRendered: ready, onStateChange: vi.fn() }
    const first = render(<ReaderFigureSnapshot {...props} />)
    await waitFor(() => expect(ready).toHaveBeenCalledTimes(1))
    const canvas = first.container.querySelector('canvas')!
    expect(canvas.width * canvas.height * 4).toBeGreaterThan(FIGURE_CACHE_BYTES)
    const end = beginFigureHandoff(props.pdfUrl)
    first.unmount()
    const translated = render(<ReaderFigureSnapshot {...props} />)
    await waitFor(() => expect(ready).toHaveBeenCalledTimes(2))
    end()
    expect(translated.container.querySelector('canvas')).toBe(canvas)
    expect(renderPdf).toHaveBeenCalledTimes(1)
    translated.unmount()
    expect(canvas.width).toBe(0)
  })

  it('never hands a detached surface to a different URL or geometry, and expires unclaimed pixels', async () => {
    vi.useFakeTimers()
    try {
      const canvas = document.createElement('canvas')
      const end = beginFigureHandoff('x')
      expect(offerSurface('x', 'box', canvas)).toBe(true)
      expect(takeSurface('y', 'box')).toBeUndefined()
      expect(takeSurface('x', 'box2')).toBeUndefined()
      const next = beginFigureHandoff('y')
      expect(canvas.width).toBe(0)
      const second = document.createElement('canvas')
      end()
      expect(offerSurface('x', 'box', second)).toBe(false)
      expect(offerSurface('y', 'box', second)).toBe(true)
      await vi.advanceTimersByTimeAsync(800)
      expect(second.width).toBe(0)
      expect(takeSurface('y', 'box')).toBeUndefined()
      next()
    } finally { vi.useRealTimers() }
  })

  it('evicts large completed crops by bytes rather than figure count', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(2400)
    for (let i = 0; i < 4; i++) {
      const state = vi.fn()
      const tall = { ...group, cropBox: [10, 20, 200, 700] as [number, number, number, number] }
      const view = render(<ReaderFigureSnapshot pdfUrl={'large-' + i + '.pdf'} group={tall} onRendered={() => undefined} onStateChange={state} />)
      await waitFor(() => expect(state).toHaveBeenCalledWith('ready'))
      expect(figureRegionCacheStats().bytes).toBeLessThanOrEqual(FIGURE_CACHE_BYTES)
      view.unmount()
    }
    expect(figureRegionCacheStats().entries).toBeLessThan(4)
  })
})
