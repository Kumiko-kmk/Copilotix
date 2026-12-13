import { describe, expect, it } from 'vitest'
import { buildReaderFigureGeometries, projectReaderFigureGroups, type FigureBox, type ReaderBlock, type ReaderFigureGeometry } from '@features/document/core'
import type { BlockMapping } from '@features/document/contract/blocks'
import { applyFigureDisplay } from '../../../src/features/reader/renderer/readerFigureDisplay'
import { figureMosaic } from '../../../src/features/reader/renderer/readerFigureMosaic'

function map(id: string, bbox: FigureBox, text = '', type = text ? 'image_caption' : 'image'): BlockMapping {
  return { id, type, order: 0, sourceText: text, ...(text ? {} : { sourceAsset: id + '.png' }),
    boxes: [{ pageIndex: 0, pageSize: [600, 800], blockPosition: id, bbox, isDiscarded: false }] }
}

const aggregate: FigureBox = [36, 82, 564, 284]
const a: FigureBox = [40, 90, 283, 272]
const b: FigureBox = [317, 90, 550, 272]
function mergedLayout(level: 'span' | 'line', boxes: FigureBox[]) {
  const panels = boxes.map((box, i) => ({ ...(level === 'span' ? { bbox: box } : {}), image_path: i ? 'b.png' : 'a.png' }))
  return JSON.stringify({ pdf_info: [{ page_size: [600, 800], para_blocks: [{
    type: 'image', blocks: [{ type: 'image_body', bbox: aggregate,
      lines: level === 'span' ? [{ bbox: aggregate, spans: panels }] : panels.map((span, i) => ({ bbox: boxes[i], spans: [span] })) }]
  }] }] })
}
const merged = [map('a', aggregate), map('caption', [40, 292, 555, 320], 'Figure 1: Measured and estimated.')]
function figure(groups: ReaderFigureGeometry[], caption: string) {
  const matching = groups.filter(g => g.captionMappingId === caption)
  expect(matching).toHaveLength(1)
  return matching[0]!
}

describe('reader figure template recovery', () => {
  it.each(['span', 'line'] as const)('recovers two panels from one block via %s rectangles, preserving parent labels', level => {
    const original = structuredClone(merged)
    const [group] = buildReaderFigureGeometries(merged, mergedLayout(level, [a, b]))
    expect(group).toMatchObject({ status: 'complete', assetSources: ['a.png', 'b.png'], mappingIds: ['a', 'caption'] })
    expect(group!.members.find(m => m.sourceAsset === 'a.png')?.bbox).toEqual(a)
    expect(group!.members.find(m => m.sourceAsset === 'b.png')).toMatchObject({ bbox: b, mappingId: undefined })
    expect(aggregate.every((v, i) => i < 2 ? group!.cropBox[i]! <= v : group!.cropBox[i]! >= v)).toBe(true)
    expect(figureMosaic(group!)?.tiles.map(tile => tile.src)).toEqual(['images/a.png', 'images/b.png'])
    expect(merged).toEqual(original)
    const blocks: ReaderBlock[] = ['![](images/a.png)', '![](images/b.png)', 'Figure 1: Measured and estimated.']
      .map((markdown, i) => ({ role: 'content', annotationKey: String(i), order: i, markdown, mappingIds: i === 2 ? ['caption'] : ['a'] }))
    const translated = blocks.map((item, i) => i === 2 ? { ...item, markdown: '图 1：实测值与估算值。' } : item)
    for (const projected of [projectReaderFigureGroups([group!], blocks), projectReaderFigureGroups([group!], translated, blocks)]) {
      expect(projected).toHaveLength(1)
      expect(projected[0]).toMatchObject({ id: group!.id, ownerBlockIndex: 0, captionBlockIndex: 2, memberBlockIndexes: [0, 1, 2] })
    }
  })

  it('retains conflicting panels with their own sources while honoring an explicit PDF choice', () => {
    const [geometry] = buildReaderFigureGeometries(merged, mergedLayout('span', [a, b]))
    const ambiguous = { ...geometry!, status: 'ambiguous' as const }
    const blocks = ['![](images/a.png)', '![](images/b.png)', 'Figure 1: Comparisons.']
      .map((markdown, i): ReaderBlock => ({ role: 'content', annotationKey: String(i), order: i, markdown, mappingIds: [i === 2 ? 'caption' : 'a'] }))
    const projected = projectReaderFigureGroups([ambiguous], blocks)
    const [automatic] = applyFigureDisplay(projected, 'doc', {})
    expect(automatic).toMatchObject({ status: 'ambiguous', preferParsed: true })
    expect(figureMosaic(automatic!)?.tiles).toHaveLength(2)
    expect(applyFigureDisplay(projected, 'doc', { [ambiguous.id]: 'pdf' })[0]).toMatchObject({ status: 'complete' })
    expect(applyFigureDisplay(projectReaderFigureGroups([ambiguous], blocks.slice(2)), 'doc', {})[0]?.status).toBe('complete')
  })

  it('does not overlay a damaged or overlapping subpanel on its sibling', () => {
    for (const bad of [[20, 90, 560, 200], [200, 90, 320, 200], [370, 90, 320, 200], [280, 90, 700, 200]] as FigureBox[]) {
      const [group] = buildReaderFigureGeometries(merged, mergedLayout('span', [a, bad]))
      expect(group?.members.every(m => m.bbox.every((v, i) => v === aggregate[i]))).toBe(true)
      expect(figureMosaic(group!)).toBeNull()
    }
    const [group] = buildReaderFigureGeometries(merged, mergedLayout('span', [a, b]))
    expect(figureMosaic({ ...group!, members: [...group!.members, group!.members[0]!] })).toBeNull()
    expect(figureMosaic({ ...group!, members: [...group!.members, { ...group!.members[0]!, sourceAsset: 'c.png' }] })).toBeNull()
  })

  it.each(['Supplementary Fig. S12:', 'Extended Data Figure 2 |', '附图 3：', '補圖 S8．', '图 2-1：', 'Fig. A.2.'])(
    'recognizes caption %s even when misclassified as text', prefix => {
      const maps = [map('a', a), map('b', b), map('caption', [40, 288, 551, 308], prefix + ' Model comparison.', 'text')]
      expect(figure(buildReaderFigureGeometries(maps), 'caption')).toMatchObject({ status: 'complete', assetSources: ['a.png', 'b.png'] })
    })

  it('does not treat prose referencing a figure as a second caption', () => {
    for (const text of ['Figure 2 shows the difference.', '图2所示结果为近似值。', 'Figure 2b and c illustrate the idea.']) {
      const maps = [map('a', a), map('b', b), map('body', [40, 289, 556, 310], text, 'text')]
      expect(buildReaderFigureGeometries(maps).some(group => group.captionMappingId === 'body')).toBe(false)
    }
  })

  it('uses independent caption directions for two adjacent columns with misleading gutters', () => {
    const maps = [
      map('l1', [30, 48, 281, 175]), map('l2', [30, 216, 281, 350]),
      map('lc1', [30, 194, 281, 213], 'Figure 1. First.'), map('lc2', [30, 370, 281, 392], 'Figure 2. Second.'),
      map('r1', [311, 89, 567, 201]), map('r2', [311, 243, 567, 360]),
      map('rc1', [311, 48, 567, 68], 'Figure 3. Third.'), map('rc2', [311, 204, 567, 224], 'Figure 4. Fourth.')
    ]
    const groups = buildReaderFigureGeometries(maps.reverse())
    for (const name of ['l1', 'l2', 'r1', 'r2']) {
      expect(figure(groups, name[0] + 'c' + name[1])).toMatchObject({ status: 'complete', assetSources: [name + '.png'] })
    }
  })

  it('retains four plus two panels when a lower grid is much closer to the upper caption', () => {
    const panels = (row: number, y: number) => [map('a' + row, [43, y, 287, y + 88]), map('b' + row, [309, y, 553, y + 88])]
    const groups = buildReaderFigureGeometries([
      ...panels(1, 24), ...panels(2, 125), map('cap1', [43, 235, 550, 258], 'Fig. 1. Four panels'),
      ...panels(3, 260), map('cap2', [43, 369, 550, 394], 'Fig. 2. Two panels')
    ])
    expect(figure(groups, 'cap1')).toMatchObject({ status: 'complete', assetSources: ['a1.png', 'b1.png', 'a2.png', 'b2.png'] })
    expect(figure(groups, 'cap2')).toMatchObject({ status: 'complete', assetSources: ['a3.png', 'b3.png'] })
  })
})
