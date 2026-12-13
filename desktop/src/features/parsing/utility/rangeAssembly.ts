import { createHash } from 'node:crypto'
import { copyFile, lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { markdownImageLocations } from '@platform/markdown/core/standardMarkdown'
import { PathPolicy } from '@platform/files/runtime/pathPolicy'
import { hashFile, isNotFound } from '@platform/files/utility/fileHash'
import { sharedCut, sharedTables } from './rangeTables'
import { MAX_RANGE_BYTES } from '../contract/parserApi'
import { pageRanges, type PageRange } from '../core/pageRanges'

const policy = new PathPolicy()
const maxDataBytes = 32 * 1024 * 1024
const imageName = /^[a-f0-9]{64}\.(?:jpg|png|jpeg|webp)$/u
const imageToken = /\b[a-f0-9]{64}\.(?:jpg|png|jpeg|webp)\b/u
const markdownImage = /!\[\]\(images\/([a-f0-9]{64}\.(?:jpg|png|jpeg|webp))\)/gu
const page = z.looseObject({
  page_idx: z.number().int().nonnegative(),
  page_size: z.tuple([z.number().positive(), z.number().positive()]),
  preproc_blocks: z.array(z.unknown()),
  para_blocks: z.array(z.unknown())
})
const layout = z.looseObject({ pdf_info: z.array(page) })
const content = z.array(z.looseObject({
  page_idx: z.number().int().nonnegative(),
  type: z.string(),
  text: z.string().optional()
}))

interface Part {
  markdown: string
  pages: z.infer<typeof page>[]
  entries: z.infer<typeof content>
  metadata: Record<string, unknown>
  assets: Map<string, string>
}

function verify(ok: unknown): asserts ok {
  if (!ok) throw new Error('Unverified parser range')
}

/** An unreadable page tree only disables the fast path. Never trust a renderer page count. */
export async function countRangePages(outputDir: string, signal: AbortSignal): Promise<number> {
  try {
    const path = policy.resolveChild(outputDir, 'original.pdf')
    const info = await lstat(path)
    if (!info.isFile() || info.size > MAX_RANGE_BYTES) return 0
    const source = await readFile(path, { signal })
    const { PDFDocument } = await import('pdf-lib')
    const pdf = await PDFDocument.load(source, { updateMetadata: false })
    signal.throwIfAborted()
    const count = pdf.getPageCount()
    // A broken page tree must not silently shorten the remote request.
    return pageRanges(count).length && count === pdf.catalog.Pages().Count().asNumber() ? count : 0
  } catch {
    signal.throwIfAborted()
    return 0
  }
}

// Never replace a filename-like string in prose, code, math or an unknown field.
// Each bitmap needs a unique source occurrence, even for identical panel pixels.
function mapReferences(value: unknown, rewrite: (file: string) => string, depth = 0): void {
  verify(depth < 48)
  if (!value || typeof value !== 'object') return
  for (const [key, child] of Object.entries(value)) {
    if (typeof child !== 'string') {
      mapReferences(child, rewrite, depth + 1)
      continue
    }
    if (key !== 'image_path' && key !== 'img_path') {
      verify(!imageToken.test(child))
      continue
    }
    if (!child) continue
    const prefix = child.startsWith('images/') ? 'images/' : ''
    const file = child.slice(prefix.length)
    verify(imageName.test(file))
    const node = value as Record<string, unknown>
    node[key] = prefix + rewrite(file)
  }
}

async function readPart(root: string, range: PageRange, signal: AbortSignal): Promise<Part> {
  const names = await readdir(root)
  const lists = names.filter(name => /(?:^|_)content_list\.json$/u.test(name))
  verify(lists.length === 1)
  const assets = new Map<string, string>()
  const ordinals = new Map<string, string>()
  const replacement = new Map<string, string>()
  const images = policy.resolveChild(root, 'images')
  const files = await readdir(images).catch((error: unknown) => {
    if (!isNotFound(error)) throw error
    return []
  })
  verify(files.length <= 512)
  let bytes = 0
  const read = async (name: string): Promise<string> => {
    const path = policy.resolveChild(root, name)
    const info = await lstat(path)
    bytes += info.size
    verify(info.isFile() && bytes <= maxDataBytes)
    return new TextDecoder('utf-8', { fatal: true }).decode(await readFile(path, { signal }))
  }
  const { pdf_info: pages, ...metadata } = layout.parse(JSON.parse(await read('layout.json')))
  const entries = content.parse(JSON.parse(await read(lists[0]!)))
  verify(pages.length === range.to - range.from && pages.every((item, i) => item.page_idx === i))
  verify(entries.length && entries.every((item, i) => item.page_idx < pages.length && item.page_idx >= (entries[i - 1]?.page_idx ?? 0)))
  // Page and operator order are invariant across the two overlapping
  // requests. A digest alone would merge repeated charts, logos and headers.
  for (const item of pages) {
    let ordinal = 0
    mapReferences(item.preproc_blocks, file => {
      verify(!ordinals.has(file))
      ordinals.set(file, (item.page_idx + range.from) + ':' + ordinal++ + ':')
      return file
    })
  }
  verify(files.length === ordinals.size)
  for (const name of files) {
    signal.throwIfAborted()
    verify(imageName.test(name))
    const path = policy.resolveChild(images, name)
    const info = await lstat(path)
    verify(info.isFile() && info.size > 0 && info.size <= maxDataBytes)
    const ordinal = ordinals.get(name)
    verify(ordinal)
    const key = createHash('sha256').update(ordinal).update(await hashFile(path)).digest('hex') + extname(name)
    verify(!assets.has(key))
    assets.set(key, path)
    replacement.set(name, key)
  }
  const rewrite = (file: string): string => {
    const canonical = replacement.get(file)
    verify(canonical)
    return canonical
  }
  mapReferences(pages, rewrite)
  mapReferences(entries, rewrite)
  const source = await read('full.md')
  // A different Markdown dialect, embedded HTML or an unbound path uses
  // the ordinary whole-document route rather than a speculative rewrite.
  const other = source.replace(markdownImage, '')
  verify(source.trim() && !other.includes('images/') && !imageToken.test(other))
  const offsets = new Map(markdownImageLocations(source).map(image => [image.start, image]))
  const markdown = source.replace(markdownImage, (match: string, file: string, offset: number) => {
    const image = offsets.get(offset)
    verify(image && !image.html && image.end === offset + match.length && image.url === 'images/' + file)
    offsets.delete(offset)
    return '![](images/' + rewrite(file) + ')'
  })
  verify(offsets.size === 0)
  return { markdown, pages, entries, metadata, assets }
}

/** An exact, unique Markdown span must be supported by the content list on
 * BOTH overlapping pages. No fuzzy concatenation or re-serialization of math. */
function boundary(left: Part, right: Part): [number, number] {
  verify(isDeepStrictEqual(left.metadata, right.metadata))
  const variants: ReturnType<typeof sharedTables> = []
  const anchors: Array<{ a: number; b: number; length: number }> = []
  for (const i of [0, 1]) {
    const prev = left.pages.at(i - 2)!
    const next = right.pages[i]!
    verify(isDeepStrictEqual(prev.page_size, next.page_size))
    const rightItems = right.entries.filter(item => item.page_idx === i)
    const candidates = new Set(rightItems.map(item => item.text?.trim()))
    const items = left.entries.filter(item => item.page_idx === prev.page_idx)
    verify(items.length <= 1024 && rightItems.length <= 1024)
    variants.push(...sharedTables({ blocks: prev.preproc_blocks, entries: items },
      { blocks: next.preproc_blocks, entries: rightItems }, i === 1))
    for (const item of items) {
      const text = item.text?.trim()
      if (!text || text.length < 48 || !candidates.has(text)) continue
      const a = left.markdown.indexOf(text), b = right.markdown.indexOf(text)
      if (a < 0 || b < 0 || a !== left.markdown.lastIndexOf(text) || b !== right.markdown.lastIndexOf(text)) continue
      anchors.push({ a, b, length: text.length })
      break
    }
    verify(anchors.length === i + 1)
  }
  const start = anchors[0]!, end = anchors[1]!
  verify(end.a >= start.a + start.length && end.b >= start.b + start.length)
  const shared = left.markdown.slice(start.a, end.a + end.length)
  const other = right.markdown.slice(start.b, end.b + end.length)
  verify(Math.min(shared.length, other.length) >= 160)
  const [a, b] = sharedCut(shared, other, variants)
  // A repeated bitmap is legal only when both ranges describe the same page.
  const overlap = JSON.stringify([left.pages.at(-2)!.preproc_blocks, left.pages.at(-1)!.preproc_blocks])
  for (const key of right.assets.keys()) if (left.assets.has(key)) verify(overlap.includes(key))
  return [start.a + a, start.b + b]
}

/** Read only the staging tree for this job. No publication until all joins prove
 * consistent and the normal parser publication pipeline succeeds. */
export async function assembleRanges(outputDir: string, jobId: string, pageCount: number, signal: AbortSignal): Promise<boolean> {
  try {
    const ranges = pageRanges(pageCount)
    verify(ranges.length > 0 && /^[a-z0-9-]+$/iu.test(jobId))
    const root = policy.resolveChild(outputDir, '.parsed.partial-' + jobId)
    const pages: Part['pages'] = [], entries: Part['entries'] = []
    const assets = new Map<string, string>()
    let previous: Part | undefined
    let markdown = '', start = 0
    for (const [i, range] of ranges.entries()) {
      signal.throwIfAborted()
      const part = await readPart(policy.resolveChild(root, 'part-' + i), range, signal)
      if (previous) {
        const [a, b] = boundary(previous, part)
        verify(a > start)
        markdown += previous.markdown.slice(start, a)
        start = b
      }
      for (const [key, path] of part.assets) {
        verify(!assets.has(key) || previous?.assets.has(key))
        assets.set(key, path)
      }
      const keep = ({ page_idx: id }: { page_idx: number }): boolean =>
        id + range.from >= range.keepFrom && id + range.from < range.keepTo
      pages.push(...part.pages.filter(keep).map(item => ({ ...item, page_idx: item.page_idx + range.from })))
      for (const entry of part.entries) if (keep(entry)) entries.push({ ...entry, page_idx: entry.page_idx + range.from })
      previous = part
    }
    verify(previous && pages.length === pageCount && pages.every((item, i) => item.page_idx === i))
    markdown += previous.markdown.slice(start)
    const folder = policy.resolveChild(root, 'joined')
    await mkdir(folder)
    if (assets.size) await mkdir(join(folder, 'images'))
    for (const [name, path] of assets) {
      signal.throwIfAborted()
      await copyFile(path, join(folder, 'images', name))
    }
    const options = { signal, flag: 'wx' }
    await writeFile(join(folder, 'full.md'), markdown, options)
    await writeFile(join(folder, 'layout.json'), JSON.stringify({ ...previous.metadata, pdf_info: pages }), options)
    await writeFile(join(folder, 'content_list.json'), JSON.stringify(entries), options)
    return true
  } catch {
    signal.throwIfAborted()
    return false
  }
}
