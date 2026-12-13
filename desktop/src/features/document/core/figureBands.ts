import type { FigureBox } from './readerFigureLayout'

type Positioned = { bbox: FigureBox; pageSize: [number, number] }
type Side = 'above' | 'below'

function aligned(a: FigureBox, b: FigureBox): boolean {
  const width = Math.min(a[2], b[2]) - Math.max(a[0], b[0])
  return width >= 0.55 * Math.min(a[2] - a[0], b[2] - b[0])
}

/**
 * A caption between two grids can be closer to the wrong grid. Infer direction
 * from the ends of a run of aligned captions, independently for each column.
 * No vote across prose/tables, between side captions, or against mixed evidence.
 * The existing graph still assigns every panel and checks the entire crop.
 */
export function stackedCaptionSides<T extends Positioned>(
  captions: readonly T[], assets: readonly T[], obstacles: readonly T[]
): Map<T, Side> {
  const result = new Map<T, Side>()
  if (captions.length < 2) return result
  const sorted = [...captions].sort((a, b) => a.bbox[1] - b.bbox[1])
  const neighbours = new Map<T, T[]>()
  const edges = new Map<T, { above: boolean; below: boolean }>()
  for (const caption of sorted) {
    const c = caption.bbox
    const tolerance = caption.pageSize[1] * 0.06
    const visible = assets.filter(asset => aligned(c, asset.bbox))
    edges.set(caption, {
      above: visible.some(({ bbox: b }) => b[3] <= c[1] && c[1] - b[3] <= tolerance),
      below: visible.some(({ bbox: b }) => b[1] >= c[3] && b[1] - c[3] <= tolerance)
    })
    neighbours.set(caption, [])
  }
  for (let i = 0; i < sorted.length; i++) {
    const first = sorted[i]!
    const a = first.bbox
    const second = sorted.slice(i + 1).find(item => item.bbox[1] > a[3] && aligned(a, item.bbox))
    if (!second) continue
    const b = second.bbox
    // Do not infer a shared direction when a spanning label meets two columns.
    if (sorted.some(other => other !== second && other !== first &&
      other.bbox[1] < b[3] && other.bbox[3] > a[3] && (aligned(a, other.bbox) || aligned(b, other.bbox)))) continue
    if (!assets.some(({ bbox }) => bbox[1] >= a[3] && bbox[3] <= b[1] && aligned(a, bbox) && aligned(b, bbox))) continue
    if (obstacles.some(({ bbox }) => bbox[1] < b[1] && bbox[3] > a[3] && aligned(a, bbox) && aligned(b, bbox))) continue
    neighbours.get(first)!.push(second)
    neighbours.get(second)!.push(first)
  }
  const seen = new Set<T>()
  for (const caption of sorted) {
    if (seen.has(caption)) continue
    const run = new Set([caption])
    for (const part of run) {
      seen.add(part)
      for (const next of neighbours.get(part)!) run.add(next)
    }
    if (run.size < 2) continue
    const above = [...run].every(item => edges.get(item)!.above)
    const below = [...run].every(item => edges.get(item)!.below)
    if (above !== below) for (const item of run) result.set(item, above ? 'above' : 'below')
  }
  return result
}
