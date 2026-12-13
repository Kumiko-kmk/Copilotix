// @vitest-environment jsdom

import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { beginFigureExport, releaseFigurePage } from '@features/reader/renderer/components/figurePageReuse'

const pdf = (): PDFDocumentProxy => ({} as PDFDocumentProxy)
const page = (): PDFPageProxy => ({ cleanup: vi.fn() } as unknown as PDFPageProxy)

afterEach(() => { vi.useRealTimers() })

describe('sharing page operators while exporting whole figures', () => {
  it('parks only successful previews of the very same exporting PDF, until drawn or cancelled', () => {
    vi.useFakeTimers()
    const first = pdf(), second = pdf()
    const a = page(), b = page(), c = page(), d = page()
    releaseFigurePage(first, a, true)
    expect(a.cleanup).toHaveBeenCalledOnce()
    const done = beginFigureExport(first)
    const other = beginFigureExport(first)
    releaseFigurePage(second, b, true)
    expect(b.cleanup).toHaveBeenCalledOnce()
    releaseFigurePage(first, c, true)
    releaseFigurePage(first, d, true)
    done()
    done()
    expect(c.cleanup).not.toHaveBeenCalled()
    expect(d.cleanup).not.toHaveBeenCalled()
    releaseFigurePage(first, c, false)
    expect(c.cleanup).toHaveBeenCalledOnce()
    other()
    expect(d.cleanup).toHaveBeenCalledOnce()
    vi.runAllTimers()
    expect(c.cleanup).toHaveBeenCalledOnce()
    expect(d.cleanup).toHaveBeenCalledOnce()
  })

  it('bounds memory across documents, and repeated previews never extend the deadline', () => {
    vi.useFakeTimers()
    const first = pdf(), second = pdf()
    const done = beginFigureExport(first), end = beginFigureExport(second)
    const pages = Array.from({ length: 6 }, page)
    for (const p of pages) releaseFigurePage(first, p, true)
    expect(pages[0]!.cleanup).not.toHaveBeenCalled()
    const last = page()
    releaseFigurePage(second, last, true)
    expect(pages[0]!.cleanup).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(1_840)
    releaseFigurePage(first, pages[1]!, true)
    expect(pages[1]!.cleanup).not.toHaveBeenCalled()
    end()
    expect(last.cleanup).toHaveBeenCalledOnce()
    expect(pages[1]!.cleanup).not.toHaveBeenCalled()
    vi.advanceTimersByTime(10)
    done()
    for (const p of pages) expect(p.cleanup).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
})
