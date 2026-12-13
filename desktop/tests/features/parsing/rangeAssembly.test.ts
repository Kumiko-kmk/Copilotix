import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkpointPageCount, pageRanges, rangeCheckpoint } from '@features/parsing/core/pageRanges'
import { assembleRanges, countRangePages } from '@features/parsing/utility/rangeAssembly'

let root: string, stage: string
const signal = new AbortController().signal
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const sentence = (n: number) => 'Page ' + n + '. The comparison uses a separate reference function for each time point and measurement site.'
const image = (i: number) => digest('source-' + i) + '.jpg'
const canonical = digest('3:0:' + digest('same-pixels')) + '.jpg'
const text = (page: number, file: string) => sentence(page) + (page === 3 ? '\n\n![](images/' + file + ')' : '') + '\n\n$$f_' + page + '(x)=x^2$$'
const source = (count: number) => Array.from({ length: count }, (_, i) => text(i, canonical)).join('\n\n')
const valid = (pages = 8) => assembleRanges(root, 'job-1', pages, signal)

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'copilotix-ranges-'))
  stage = join(root, '.parsed.partial-job-1')
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function fixture(count = 8) {
  for (const [i, range] of pageRanges(count).entries()) {
    const dir = join(stage, 'part-' + i)
    const file = image(i)
    const pages = Array.from({ length: range.to - range.from }, (_, j) => j + range.from)
    await mkdir(dir, { recursive: true })
    if (pages.includes(3)) {
      await mkdir(join(dir, 'images'))
      await writeFile(join(dir, 'images', file), 'same-pixels')
    }
    await writeFile(join(dir, 'full.md'), pages.map(page => text(page, file)).join('\n\n'))
    await writeFile(join(dir, 'layout.json'), JSON.stringify({
      _backend: 'vlm',
      pdf_info: pages.map((page, page_idx) => ({
        page_idx, page_size: [612, 792], para_blocks: [],
        preproc_blocks: [{ type: 'text', text: sentence(page) }, ...(page === 3 ? [{ image_path: file }] : [])]
      }))
    }))
    await writeFile(join(dir, 'paper_content_list.json'), JSON.stringify(pages.flatMap((page, page_idx) => [
      { page_idx, type: 'text', text: sentence(page) },
      ...(page === 3 ? [{ page_idx, type: 'image', img_path: 'images/' + file }] : [])
    ])))
  }
}

// A real parser can emit a named operator as either log(x) or \log(x).
// The two representations must still agree within each original result.
async function table(i: number, page: 3 | 4, formula: string, pixels = 'table') {
  const dir = join(stage, 'part-' + i)
  const item = page - pageRanges(8)[i]!.from
  const name = image(i + 50)
  const body = '<table><tr><td> $' + formula + '$ </td></tr></table>'
  const html = '<table><tr><td><eq>' + formula + '</eq></td></tr></table>'
  await writeFile(join(dir, 'images', name), pixels)
  const layout = join(dir, 'layout.json')
  const data = JSON.parse(await readFile(layout, 'utf8'))
  data.pdf_info[item].preproc_blocks.push({ type: 'table', html, image_path: name })
  await writeFile(layout, JSON.stringify(data))
  const list = join(dir, 'paper_content_list.json')
  const entries = JSON.parse(await readFile(list, 'utf8'))
  entries.push({ page_idx: item, type: 'table', table_body: body, img_path: 'images/' + name })
  entries.sort((a: { page_idx: number }, b: { page_idx: number }) => a.page_idx - b.page_idx)
  await writeFile(list, JSON.stringify(entries))
  const md = join(dir, 'full.md')
  const part = text(page, image(i))
  await writeFile(md, (await readFile(md, 'utf8')).replace(part, () => page === 3 ? part + '\n\n' + body : body + '\n\n' + part))
  return body
}

describe('strict range assembly', () => {
  it.each([3, 4] as const)('retains the exact table from page %i across an operator notation variant', async page => {
    await fixture()
    const first = await table(0, page, 'O(log_{k}(n))')
    const second = await table(1, page, 'O(\\log_{k}(n))')
    expect(await valid()).toBe(true)
    const joined = join(stage, 'joined')
    const output = await readFile(join(joined, 'full.md'), 'utf8')
    const stored = JSON.parse(await readFile(join(joined, 'content_list.json'), 'utf8'))
    expect(stored.filter((item: { type: string }) => item.type === 'table')).toEqual([
      expect.objectContaining({ page_idx: page, table_body: page === 3 ? first : second })
    ])
    expect(output).toContain(page === 3 ? first : second)
    expect(output).not.toContain(page === 3 ? second : first)
    expect(output.match(/<table>/gu)).toHaveLength(1)
    expect(output.replace(/<table>.+?<\/table>\n\n/u, '')).toBe(source(8))
  })

  it.each([
    ['O(\\log_{k}(n+1))', 'table'], ['O(\\ln_{k}(n))', 'table'], ['O(\\log_{k}(n))', 'other'],
    ['O(log_{k}(m))', 'table'], ['O(\\log_{k}(n)) + 0', 'table']
  ])('rejects different table values, operators and pixels (%s, %s)', async (formula, pixels) => {
    await fixture()
    await table(0, 4, 'O(log_{k}(n))')
    await table(1, 4, formula, pixels)
    expect(await valid()).toBe(false)
    expect(await readdir(stage)).not.toContain('joined')
  })

  it('covers each retained page exactly once and every boundary with two shared pages', () => {
    for (let n = 8; n <= 30; n++) {
      const ranges = pageRanges(n)
      expect(checkpointPageCount(rangeCheckpoint(n))).toBe(n)
      expect(ranges[0]?.from).toBe(0)
      expect(ranges.at(-1)?.to).toBe(n)
      for (const [i, r] of ranges.entries()) {
        expect(r.keepFrom).toBe(i ? ranges[i - 1]!.keepTo : 0)
        if (i) expect(ranges[i - 1]!.to - r.from).toBe(2)
      }
    }
    for (const n of [0, 1, 7, 8.1, 31, Infinity]) expect(pageRanges(n)).toEqual([])
    for (const value of ['ranges-v2-12', 'ranges-v1-08', 'ranges-v1-31', '../8']) expect(checkpointPageCount(value)).toBeNull()
  })

  it('counts the original PDF locally and disables only the shortcut for untrusted page counts', async () => {
    const file = join(root, 'original.pdf')
    const pdf = await PDFDocument.create()
    for (let i = 0; i < 8; i++) pdf.addPage()
    await writeFile(file, await pdf.save())
    expect(await countRangePages(root, signal)).toBe(8)
    await writeFile(file, 'not a pdf')
    expect(await countRangePages(root, signal)).toBe(0)
    await expect(countRangePages(root, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  })

  it.each([8, 15, 30])('stitches %i pages without changing math, text, ordering or repeated boundary pixels', async count => {
    await fixture(count)
    expect(await valid(count)).toBe(true)
    const joined = join(stage, 'joined')
    expect(await readFile(join(joined, 'full.md'), 'utf8')).toBe(source(count))
    expect(await readdir(join(joined, 'images'))).toEqual([canonical])
    expect(await readFile(join(joined, 'images', canonical), 'utf8')).toBe('same-pixels')
    const list = JSON.parse(await readFile(join(joined, 'content_list.json'), 'utf8')) as Array<{ page_idx: number; type: string }>
    expect(list.filter(item => item.type === 'text').map(item => item.page_idx)).toEqual(Array.from({ length: count }, (_, i) => i))
    expect(list.filter(item => item.type === 'image')).toEqual([{ page_idx: 3, type: 'image', img_path: 'images/' + canonical }])
    const layout = JSON.parse(await readFile(join(joined, 'layout.json'), 'utf8')) as { pdf_info: Array<{ page_idx: number }> }
    expect(layout.pdf_info.map(item => item.page_idx)).toEqual(Array.from({ length: count }, (_, i) => i))
    expect(await readdir(root)).toEqual(['.parsed.partial-job-1'])
  })

  it.each([
    ['full.md', (s: string) => s.replace('f_3', 'g_3')],
    ['full.md', (s: string) => s + '\n\n' + sentence(3)],
    ['full.md', (s: string) => s.replace('images/', 'images/../')],
    ['full.md', (s: string) => s + ' prose ' + image(1)],
    ['full.md', (s: string) => s + '\n\n~~~md\n![](images/' + image(1) + ')\n~~~'],
    ['full.md', (s: string) => s + '\n\n$![](images/' + image(1) + ')$'],
    ['full.md', (s: string) => s + '\n\n\\![](images/' + image(1) + ')'],
    ['layout.json', (s: string) => s.replace('image_path', 'unexpected_name')],
    ['paper_content_list.json', (s: string) => s.replace('images/', 'images/../')],
    ['layout.json', (s: string) => s.replace('612', '610')],
    ['layout.json', (s: string) => s.replace('Page 3.', 'Page 4.')],
    ['layout.json', (s: string) => s.replace('vlm', 'different')],
    ['layout.json', (s: string) => s.replace('"page_idx":0', '"page_idx":1')],
    ['paper_content_list.json', (s: string) => s.replace('Page 4.', 'Page 5.')],
    ['images/' + image(1), () => 'different-pixels']
  ] as const)('falls back on a contradictory or nonunique boundary in %s', async (path, mutate) => {
    await fixture()
    const file = join(stage, 'part-1', path)
    await writeFile(file, mutate(await readFile(file, 'utf8')))
    expect(await valid()).toBe(false)
    expect(await readdir(stage)).not.toContain('joined')
  })

  it('retains identical charts on distinct pages without ambiguous ownership', async () => {
    await fixture()
    const folder = join(stage, 'part-0')
    const second = image(9)
    await writeFile(join(folder, 'images', second), 'same-pixels')
    const layout = join(folder, 'layout.json')
    const data = JSON.parse(await readFile(layout, 'utf8'))
    data.pdf_info[0].preproc_blocks.push({ image_path: second })
    await writeFile(layout, JSON.stringify(data))
    const md = join(folder, 'full.md')
    await writeFile(md, '![](images/' + second + ')\n\n' + await readFile(md, 'utf8'))
    expect(await valid()).toBe(true)
    const key = digest('0:0:' + digest('same-pixels')) + '.jpg'
    const joined = join(stage, 'joined')
    expect(await readFile(join(joined, 'full.md'), 'utf8')).toBe('![](images/' + key + ')\n\n' + source(8))
    expect((await readdir(join(joined, 'images'))).sort()).toEqual([key, canonical].sort())
  })

  it('does not treat cancellation as permission to submit again', async () => {
    await fixture()
    await expect(assembleRanges(root, 'job-1', 8, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
    expect(await assembleRanges(root, 'job/../job-1', 8, signal)).toBe(false)
    expect(await readdir(stage)).not.toContain('joined')
  })
})
