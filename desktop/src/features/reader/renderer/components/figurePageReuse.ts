import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'

// Preview and archival crops often hit the same page a few frames apart.
// Let the second render reuse PDF.js's operators rather than decoding twice.
// Page object identity keeps different documents and revisions separate.
const activeExports = new WeakMap<PDFDocumentProxy, number>()
const held = new Map<PDFPageProxy, { document: PDFDocumentProxy; timer: number }>()
const PAGE_LIMIT = 6
const MAX_HOLD_MS = 1_850

function discard(page: PDFPageProxy): void {
  const entry = held.get(page)
  if (entry) {
    window.clearTimeout(entry.timer)
    held.delete(page)
  }
  // PDF.js defers cleanup when a different render still needs the page.
  page.cleanup?.()
}

export function beginFigureExport(document: PDFDocumentProxy): () => void {
  activeExports.set(document, (activeExports.get(document) ?? 0) + 1)
  let closed = false
  return () => {
    if (closed) return
    closed = true
    const remaining = (activeExports.get(document) ?? 1) - 1
    if (remaining) activeExports.set(document, remaining)
    else {
      activeExports.delete(document)
      for (const [page, entry] of held) if (entry.document === document) discard(page)
    }
  }
}

export function releaseFigurePage(document: PDFDocumentProxy, page: PDFPageProxy, preview: boolean): void {
  if (!preview || !activeExports.has(document)) return discard(page)
  if (held.has(page)) return // repeated previews must not extend the deadline
  if (held.size >= PAGE_LIMIT) discard(held.keys().next().value!)
  const timer = window.setTimeout(() => discard(page), MAX_HOLD_MS)
  held.set(page, { document, timer })
}
