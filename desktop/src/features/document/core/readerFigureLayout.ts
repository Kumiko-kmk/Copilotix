/** A PDF rectangle [x0, y0, x1, y1] in layout coordinates. */
export type FigureBox = [number, number, number, number]

export interface FigureLayoutHint {
  id: string
  pageIndex: number
  pageSize: [number, number]
  assets: Array<{ sourceAsset: string; bbox: FigureBox; aggregate?: FigureBox }>
  captionTexts: string[]
  supportingTexts: string[]
  texts: Array<{ sourceText: string; bbox: FigureBox; type: string }>
  unresolvedAssets: string[]
}
type LayoutNode = { type?: string; bbox?: unknown; text?: string; blocks?: LayoutNode[];
  lines?: Array<{ bbox?: unknown; spans?: Array<{ image_path?: string; content?: string; bbox?: unknown }> }> }

export function validBox(box: unknown, size: unknown): box is FigureBox {
  return Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) &&
    Array.isArray(size) && size.length === 2 && size.every(v => Number.isFinite(v) && v > 0) &&
    box[0] >= 0 && box[1] >= 0 && box[2] > box[0] && box[3] > box[1] && box[2] <= size[0] && box[3] <= size[1]
}

// MinerU can put several independently positioned panels in one body block.
// Prefer a complete, non-overlapping partition. Never mix a broad fallback
// rectangle with only some of the children: it would hide its neighbours.
function panelAssets(node: LayoutNode, box: FigureBox): FigureLayoutHint['assets'] {
  const panels = (node.lines ?? []).flatMap(line => (line.spans ?? []).flatMap(span =>
    span.image_path ? [{ sourceAsset: span.image_path, span: span.bbox, line: line.bbox }] : []))
  if (panels.length > 1 && panels.length <= 256 && new Set(panels.map(p => p.sourceAsset)).size === panels.length) {
    for (const level of ['span', 'line'] as const) {
      const boxes = panels.map(panel => panel[level])
      if (!boxes.every((b): b is FigureBox => validBox(b, [box[2], box[3]]) && b[0] >= box[0] && b[1] >= box[1])) continue
      if (boxes.some((a, i) => boxes.some((b, j) => j < i && Math.min(a[2], b[2]) > Math.max(a[0], b[0]) &&
        Math.min(a[3], b[3]) > Math.max(a[1], b[1])))) continue
      return panels.map(({ sourceAsset }, i) => ({ sourceAsset, bbox: boxes[i]!, aggregate: box }))
    }
  }
  return panels.map(({ sourceAsset }) => ({ sourceAsset, bbox: box }))
}

/** Read existing layout metadata without rebuilding mappings or their IDs. */
export function readFigureLayoutHints(json?: string): FigureLayoutHint[] {
  if (!json) return []
  try {
    const layout = JSON.parse(json) as { pdf_info?: Array<{ page_idx?: number; page_size?: [number, number]; para_blocks?: LayoutNode[] }> }
    if (!Array.isArray(layout.pdf_info)) return []
    return layout.pdf_info.flatMap((page, pageOrder) => {
      const size = page.page_size
      const pageIndex = page.page_idx ?? pageOrder
      if (!size || size.length !== 2 || !size.every(v => Number.isFinite(v) && v > 0) || !Number.isInteger(pageIndex) || pageIndex < 0) return []
      return (page.para_blocks ?? []).flatMap((parent, parentIndex) => {
        if (!['image', 'chart'].includes(parent.type ?? '')) return []
        const assets: FigureLayoutHint['assets'] = []
        const captionTexts: string[] = []
        const supportingTexts: string[] = []
        const texts: FigureLayoutHint['texts'] = []
        const unresolvedAssets: string[] = []
        const walk = (node: LayoutNode): void => {
          const text = node.text?.trim() || (node.lines ?? []).flatMap(l => (l.spans ?? []).map(s => s.content ?? '')).join(' ').trim()
          if (text) {
            if (/^(?:image|chart)_caption$/u.test(node.type ?? '')) captionTexts.push(text)
            else supportingTexts.push(text)
          }
          const box = node.bbox
          if (validBox(box, size)) {
            assets.push(...panelAssets(node, box))
            if (text && !['image', 'chart', 'image_body', 'chart_body'].includes(node.type ?? '')) {
              texts.push({ sourceText: text, bbox: box, type: node.type ?? 'text' })
            }
          } else {
            for (const line of node.lines ?? []) for (const span of line.spans ?? []) if (span.image_path) unresolvedAssets.push(span.image_path)
          }
          for (const child of node.blocks ?? []) walk(child)
        }
        walk(parent)
        return assets.length || unresolvedAssets.length ? [{ id: 'layout-figure-' + pageIndex + '-' + parentIndex, pageIndex, pageSize: size, assets, captionTexts, supportingTexts, texts, unresolvedAssets }] : []
      })
    })
  } catch { return [] }
}
