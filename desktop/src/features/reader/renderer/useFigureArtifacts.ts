import React from 'react'
import { acquirePdfDocument } from '@platform/pdf/renderer/pdfDocumentCache'
import { hasSavedFigureCrop, renderDocumentRegion } from './components/ReaderFigureSnapshot'
import type { ReaderFigureGeometry } from '@features/document/core'
import { FigurePngEncoder } from './figurePng'
import { beginFigureExport } from './components/figurePageReuse'

/**
 * Avoid repeating IPC and disk checks for crops confirmed in this session.
 * A changed layout gives a new geometry key, so a stale entry is never reused for new geometry.
 */
const confirmedCrops = new Set<string>()
const CONFIRMED_LIMIT = 4096
/** Test isolation only: forget crops confirmed by earlier cases. */
export function forgetConfirmedCrops(): void { confirmedCrops.clear() }
function confirmCrop(key: string): void {
  confirmedCrops.add(key)
  if (confirmedCrops.size > CONFIRMED_LIMIT) confirmedCrops.delete(confirmedCrops.values().next().value!)
}

/** Shared by the reader and archive: newly imported papers need crops before either view exists. */
export async function ensureFigureArtifacts(documentId: string, pdfUrl: string,
  geometries: readonly ReaderFigureGeometry[], signal: AbortSignal,
  onProgress?: (available: number, failed: number, total: number) => void,
  /** Called once, before the first crop that has to be rendered from the PDF (none were stored). */
  onRender?: () => void,
  // A partial manifest or failed decode must be verified again by Main.
  recheck = false): Promise<{ available: number; failed: number }> {
  const persist = window.copilotix?.cacheDocumentFigure
  const figures = geometries.filter(geometry => geometry.status === 'complete')
  const result = { available: 0, failed: 0 }
  if (!persist || !figures.length) return result
  const encoder = new FigurePngEncoder()
  let handle: ReturnType<typeof acquirePdfDocument> | undefined
  let endExport: (() => void) | undefined
  const release = (): void => {
    endExport?.()
    handle?.release()
  }
  signal.addEventListener('abort', release, { once: true })
  try {
    for (const geometry of figures) {
      signal.throwIfAborted()
      const request = { documentId, figureId: geometry.id,
        geometryKey: JSON.stringify([geometry.pageIndex, geometry.cropBox, geometry.pageSize]) }
      const confirmed = [documentId, geometry.id, request.geometryKey].join('|')
      if (!recheck && (confirmedCrops.has(confirmed) || await hasSavedFigureCrop(pdfUrl, geometry))) { confirmCrop(confirmed); result.available++; onProgress?.(result.available, result.failed, figures.length); continue }
      try {
        const existing = await persist(request)
        signal.throwIfAborted()
        if (existing.imagePath) { confirmCrop(confirmed); result.available++; onProgress?.(result.available, result.failed, figures.length); continue }
        if (!handle) onRender?.()
        handle ??= acquirePdfDocument(pdfUrl)
        const document = await handle.promise
        signal.throwIfAborted()
        endExport ??= beginFigureExport(document)
        const canvas = await renderDocumentRegion(document, geometry, 1800, signal)
        try {
          const png = await encoder.encode(canvas, signal)
          signal.throwIfAborted()
          const saved = await persist({ ...request, sourceRevision: existing.sourceRevision, pngBytes: png })
          if (saved.imagePath) { confirmCrop(confirmed); result.available++ }
          else result.failed++
        } finally { canvas.width = 0; canvas.height = 0 }
      } catch (error) {
        signal.throwIfAborted()
        result.failed++
        console.warn('整图文件暂未生成', geometry.id, error)
      }
      onProgress?.(result.available, result.failed, figures.length)
      // Both the IPC write and the next lookup yield to other work. A timer
      // between crops can be throttled for seconds in a background window.
    }
    return result
  } finally {
    encoder.dispose()
    signal.removeEventListener('abort', release)
    release()
  }
}

/** Materialize all reliable figures once per paper, including figures below the viewport. */
export function useFigureArtifacts(documentId: string, pdfUrl: string | undefined, geometries: readonly ReaderFigureGeometry[]): void {
  React.useEffect(() => {
    if (!pdfUrl || !geometries.length) return
    const controller = new AbortController()
    void ensureFigureArtifacts(documentId, pdfUrl, geometries, controller.signal)
      .catch(error => { if (!controller.signal.aborted) console.warn('整图文件生成中断', error) })
    return () => controller.abort()
  }, [documentId, pdfUrl, geometries])
}
