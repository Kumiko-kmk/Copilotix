import { figureAssetName, type ReaderFigureGeometry } from '@features/document/core'
import { markdownImageLocations } from '@platform/markdown/core/standardMarkdown'

export interface FigureArtifact {
  figureId: string
  imagePath: string
  sourceRevision: string
  pageIndex: number
  cropBox: ReaderFigureGeometry['cropBox']
  mappingIds: string[]
  sourceAssets: string[]
  width: number
  height: number
  pngSha256: string
}
export interface FigureArtifactManifest { version: 1; figures: FigureArtifact[] }
interface ImageLocation { name: string; start: number; end: number; html: boolean }
export interface FigureMarkdownIndex { markdown: string; images: readonly ImageLocation[] }

/** Keep offsets, never the full syntax tree. Offsets are only usable on the exact source indexed. */
export function indexFigureMarkdown(markdown: string): FigureMarkdownIndex {
  const images = markdownImageLocations(markdown).map(({ url, ...position }) => ({ name: figureAssetName(url), ...position }))
  return { markdown, images }
}

/** A derived sharing/export projection; original Markdown and mappings stay intact. */
export function projectFigureMarkdown(markdown: string, figures: readonly FigureArtifact[], index?: FigureMarkdownIndex): string {
  if (!figures.length) return markdown
  const { images } = index?.markdown === markdown ? index : indexFigureMarkdown(markdown)
  const owners = new Map<string, FigureArtifact | null>()
  for (const figure of figures) for (const asset of figure.sourceAssets) {
    const name = figureAssetName(asset)
    const previous = owners.get(name)
    owners.set(name, previous === undefined || previous?.figureId === figure.figureId ? figure : null)
  }
  const inserted = new Set<string>()
  const pieces: string[] = []
  let offset = 0
  for (const { name, start, end, html } of images) {
    const figure = owners.get(name)
    if (!figure || start < offset) continue
    pieces.push(markdown.slice(offset, start))
    if (!inserted.has(figure.figureId)) {
      pieces.push(html ? '<img src="' + figure.imagePath + '" alt="">' : '![](' + figure.imagePath + ')')
      inserted.add(figure.figureId)
    }
    offset = end
  }
  if (!pieces.length) return markdown
  pieces.push(markdown.slice(offset))
  return pieces.join('')
}
