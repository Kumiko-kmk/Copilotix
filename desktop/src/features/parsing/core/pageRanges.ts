import { rangeCount } from '../contract/parserApi'

/** Ranges use 0-based, half-open intervals. The extra page on either side
 * preserves paragraphs, tables and captions continued onto the next page. */
export interface PageRange {
  from: number
  to: number
  keepFrom: number
  keepTo: number
}

export function pageRanges(pages: number): PageRange[] {
  const count = rangeCount(pages)
  return Array.from({ length: count }, (_, i) => {
    const keepFrom = Math.floor(pages * i / count)
    const keepTo = Math.floor(pages * (i + 1) / count)
    return { from: Math.max(0, keepFrom - 1), to: Math.min(pages, keepTo + 1), keepFrom, keepTo }
  })
}

export function remoteRangeId(taskId: string, index: number): string {
  return taskId + '-part-' + index
}

export function rangeCheckpoint(pages: number): string {
  return 'ranges-v1-' + pages
}

export function checkpointPageCount(dataId: string): number | null {
  const match = /^ranges-v1-(\d{1,2})$/u.exec(dataId)
  const count = Number(match?.[1])
  return pageRanges(count).length && dataId === rangeCheckpoint(count) ? count : null
}
