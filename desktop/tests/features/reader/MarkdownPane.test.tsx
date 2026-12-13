// @vitest-environment jsdom

import React from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReaderBlock } from '@features/document/core'
import { buildReaderDocumentBlocks } from '@features/document/core'
import type { BlockSelection } from '@features/reader/contract/readerTypes'
import type { ReaderFigureGroup } from '@features/document/core'
import { REORDER_HOLD_MS } from '../../../src/features/reader/renderer/components/ReaderBlockReorder'
import MarkdownPane, { MARKDOWN_BLOCKS_PER_FRAME, MARKDOWN_INITIAL_BLOCKS } from '../../../src/features/reader/renderer/components/MarkdownPane'
import { collectAnnotationBlockTexts } from '../../../src/features/reader/renderer/readerAnnotations'
import type { ReaderNote } from '@features/reader/contract/readerNotes'

const figureMock = vi.hoisted(() => ({
  initial: 'ready' as string,
  notify: undefined as ((state: string) => void) | undefined,
  callbacks: new Map<string, (state: string) => void>()
}))

vi.mock('../../../src/features/reader/renderer/components/ReaderFigureSnapshot', () => ({
  default: (props: { group: ReaderFigureGroup; onStateChange(state: string): void }) => {
    React.useEffect(() => { figureMock.notify = props.onStateChange; figureMock.callbacks.set(props.group.id, props.onStateChange); props.onStateChange(figureMock.initial) }, [])
    return <div className="reader-figure-snapshot" data-reader-annotation-ignore="true" data-rendered="true">original PDF figure</div>
  }
}))

let naturalWidth = 320
let decodeImage: ReturnType<typeof vi.fn>
let scrollIntoView: ReturnType<typeof vi.fn>

class ResizeObserverMock {
  observe(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  figureMock.initial = 'ready'
  figureMock.notify = undefined
  figureMock.callbacks.clear()
  naturalWidth = 320
  decodeImage = vi.fn().mockResolvedValue(undefined)
  scrollIntoView = vi.fn()
  vi.stubGlobal('ResizeObserver', ResizeObserverMock)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('markdown-minimap') ? 60 : 400
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('markdown-minimap') ? 400 : 200
  })
  // The pane becomes ready only after the minimap's first overview, which needs a laid-out scroller.
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('markdown-scroll') ? 1_000 : 0
  })
  Object.defineProperty(HTMLImageElement.prototype, 'complete', {
    configurable: true,
    get: () => false
  })
  Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', {
    configurable: true,
    get: () => naturalWidth
  })
  Object.defineProperty(HTMLImageElement.prototype, 'decode', {
    configurable: true,
    value: decodeImage
  })
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: scrollIntoView
  })
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ top: 120, right: 220, bottom: 144, left: 100, width: 120, height: 24, x: 100, y: 120, toJSON: () => ({}) })
  })
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('MarkdownPane', () => {
  it('does not edit on single clicks and edits on double click, including an unmapped paragraph', async () => {
    const save = vi.fn(async () => undefined)
    const paragraph = { ...block('paragraph', 'Editable paragraph'), annotationKey: 'content:0', contentIndex: 0, mappingIds: [] }
    const view = render(<MarkdownPane active blocks={[paragraph]} assetBaseUrl="copilotix-asset://task/" taskId="task" view="original" annotations={[]}
      highlightColor="yellow" onHighlightColorChange={() => undefined} onReplaceAnnotations={async () => undefined} selection={null} onSelect={vi.fn()}
      blockEditing={{ view: 'original', save }} />)
    await waitFor(() => expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('ready'))
    fireEvent.click(view.getByText('Editable paragraph'))
    fireEvent.click(view.getByText('Editable paragraph'))
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(view.queryByRole('textbox', { name: '编辑原文段落' })).toBeNull()
    fireEvent.doubleClick(view.getByText('Editable paragraph'))
    const editor = view.getByRole('textbox', { name: '编辑原文段落' })
    fireEvent.change(editor, { target: { value: 'Edited paragraph' } })
    fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true })
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ contentIndex: 0 }), 'Edited paragraph'))
  })
  it('renders preserved merged HTML cells, superscripts, and repaired cell math through the reader model', async () => {
    const source = '<table><tr><td rowspan="2">Group<sup>12</sup></td><td colspan="2">$\\left.{x}$</td></tr><tr><td>A<sub>i</sub></td><td>B</td></tr></table>'
    const blocks = buildReaderDocumentBlocks(source, '', null, []).original
    const view = renderPane(blocks, null, vi.fn())
    await waitFor(() => expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('ready'))
    expect(view.container.querySelector('td[rowspan="2"]')?.textContent).toBe('Group12')
    expect(view.container.querySelector('td[colspan="2"] .katex')).not.toBeNull()
    expect(view.container.querySelector('sup')?.textContent).toBe('12')
    expect(view.container.querySelector('sub')?.textContent).toBe('i')
    expect(view.container.querySelector('.katex-error')).toBeNull()
  })

  it('reveals content only after images decode and does not rebuild images for selection changes', async () => {
    const blocks = [block('image', 'Before\n\n![figure](images/figure.png)\n\nAfter')]
    const onSelect = vi.fn()
    const view = renderPane(blocks, null, onSelect)
    const article = view.container.querySelector('article')!
    const image = view.container.querySelector('img')!

    expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('loading')
    expect(article.getAttribute('aria-hidden')).toBe('true')
    expect(image.getAttribute('loading')).toBe('eager')

    fireEvent.load(image)
    await waitFor(() => expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('ready'))
    expect(article.getAttribute('aria-hidden')).toBe('false')
    expect(view.container.querySelector<HTMLCanvasElement>('.markdown-minimap-canvas')!.width).toBeGreaterThan(1)
    expect(decodeImage).toHaveBeenCalledTimes(1)

    view.rerender(
      <MarkdownPane
        active
        blocks={blocks}
        assetBaseUrl="copilotix-asset://task/"
        taskId="task"
        view="original"
        annotations={[]}
        highlightColor="yellow"
        onHighlightColorChange={() => undefined}
        onReplaceAnnotations={async () => undefined}
        selection={{ mappingId: 'image', origin: 'markdown' }}
        onSelect={onSelect}
      />
    )
    expect(view.container.querySelector('img')).toBe(image)
    expect(decodeImage).toHaveBeenCalledTimes(1)
  })

  it('mounts a long paper over several frames and becomes ready only once every block exists', async () => {
    // Drive only the frame clock. Real timeouts and the minimap measurement stay active.
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    const nextFrame = () => act(async () => { vi.advanceTimersToNextFrame() })
    const total = MARKDOWN_INITIAL_BLOCKS + MARKDOWN_BLOCKS_PER_FRAME * 2 + 5
    const blocks = Array.from({ length: total }, (_, index) => block(`block-${index}`, `Paragraph ${index}`))
    const view = renderPane(blocks, null, vi.fn())
    const scroll = view.container.querySelector('.markdown-scroll')!

    expect(view.container.querySelectorAll('.markdown-block')).toHaveLength(MARKDOWN_INITIAL_BLOCKS)
    expect(scroll.getAttribute('data-render-state')).toBe('loading')
    // Opening at the top shows paragraphs while the rest mounts, without a loading cover.
    expect(scroll.classList.contains('markdown-render-progressive')).toBe(true)
    expect(view.queryByText(`段落 ${MARKDOWN_INITIAL_BLOCKS} / ${total}`)).toBeNull()

    for (let mounted = MARKDOWN_INITIAL_BLOCKS; mounted < total; mounted += MARKDOWN_BLOCKS_PER_FRAME) {
      await nextFrame()
      expect(view.container.querySelectorAll('.markdown-block')).toHaveLength(Math.min(total, mounted + MARKDOWN_BLOCKS_PER_FRAME))
      expect(scroll.getAttribute('data-render-state')).toBe('loading')
    }
    // Allow two layout frames for assets, then the first overview before revealing the reader.
    await nextFrame()
    expect(scroll.getAttribute('data-render-state')).toBe('loading')
    await nextFrame()
    expect(scroll.getAttribute('data-render-state')).toBe('preparing')
    await nextFrame()
    expect(scroll.getAttribute('data-render-state')).toBe('ready')
    expect(view.container.querySelector<HTMLCanvasElement>('.markdown-minimap-canvas')!.width).toBeGreaterThan(1)
    expect(view.container.querySelectorAll('.markdown-block')).toHaveLength(total)
    expect(view.container.querySelector('[data-block-ids="block-0"]')).not.toBeNull()
    expect(view.container.querySelector(`[data-block-ids="block-${total - 1}"]`)).not.toBeNull()
  })

  it('keeps a ready pane stable when equivalent blocks arrive in a new array', async () => {
    const selection: BlockSelection = { mappingId: 'image', origin: 'pdf', blockPosition: '0-1' }
    const blocks = [block('image', 'Before\n\n![figure](images/figure.png)\n\nAfter')]
    const view = renderPane(blocks, selection, vi.fn())
    const scroller = view.container.querySelector<HTMLElement>('.markdown-scroll')!
    const article = view.container.querySelector('article')!
    const image = view.container.querySelector('img')!

    fireEvent.load(image)
    await waitFor(() => expect(scroller.getAttribute('data-render-state')).toBe('ready'))
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1))
    scroller.scrollTop = 420

    view.rerender(
      <MarkdownPane
        active
        blocks={blocks.map((item) => ({ ...item, mappingIds: [...item.mappingIds] }))}
        assetBaseUrl="copilotix-asset://task/"
        taskId="task"
        view="original"
        annotations={[]}
        highlightColor="yellow"
        onHighlightColorChange={() => undefined}
        onReplaceAnnotations={async () => undefined}
        selection={selection}
        onSelect={() => undefined}
      />
    )

    expect(scroller.getAttribute('data-render-state')).toBe('ready')
    expect(view.container.querySelector('article')).toBe(article)
    expect(view.container.querySelector('img')).toBe(image)
    expect(scroller.scrollTop).toBe(420)
    expect(decodeImage).toHaveBeenCalledTimes(1)
    expect(scrollIntoView).toHaveBeenCalledTimes(1)

    view.rerender(
      <MarkdownPane
        active
        blocks={blocks}
        assetBaseUrl="copilotix-asset://task/"
        taskId="task"
        view="original"
        annotations={[]}
        highlightColor="yellow"
        onHighlightColorChange={() => undefined}
        onReplaceAnnotations={async () => undefined}
        selection={{ ...selection }}
        onSelect={() => undefined}
      />
    )
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(2))
  })

  it('shows a complete-render error and retries with a fresh image tree', async () => {
    const view = renderPane([block('image', '![figure](images/broken.png)')], null, vi.fn())
    const firstImage = view.container.querySelector('img')!
    fireEvent.error(firstImage)

    await waitFor(() => expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('error'))
    expect(view.getByText('Markdown 无法完整显示')).toBeTruthy()

    fireEvent.click(view.getByRole('button', { name: '重新加载' }))
    const secondImage = view.container.querySelector('img')!
    expect(secondImage).not.toBe(firstImage)
    fireEvent.load(secondImage)
    await waitFor(() => expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('ready'))
  })

  it('shows a complete-render error when rendering exceeds 30 seconds', async () => {
    vi.useFakeTimers()
    const view = renderPane([block('image', '![figure](images/slow.png)')], null, vi.fn())

    expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('loading')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })

    expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('error')
    expect(view.getByText('Markdown 资源加载超过 30 秒，请重新加载。')).toBeTruthy()
  })

  it('renders academic HTML and KaTeX while removing unsafe markup', async () => {
    const markdown = [
      'H<sub>2</sub>O and citation<sup>12</sup> keep literal <12>.',
      '<table><tbody><tr><th rowspan="2">Header</th><td colspan="2" onclick="alert(1)">Inline $x + y$</td></tr><tr><td>Paren \\(a / b\\)</td><td>Display $$E=mc^2$$</td></tr><tr><td colspan="2">Bracket \\[z^2\\]</td><td><code>$raw$</code></td></tr><tr><td>Price $100</td><td>unfinished $q</td><td>Third</td></tr></tbody></table>',
      '$E=mc^2$',
      '<a href="javascript:alert(1)">unsafe</a><script>alert(2)</script>'
    ].join('\n\n')
    const view = renderPane([block('academic', markdown)], null, vi.fn())
    await waitFor(() => expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('ready'))

    expect(view.container.querySelector('sub')?.textContent).toBe('2')
    expect(view.container.querySelector('sup')?.textContent).toBe('12')
    expect(view.container.querySelector('.markdown-table-scroll > table')).toBeTruthy()
    expect(view.container.querySelector('td')?.textContent).toContain('Inline')
    expect(view.container.querySelector('td')?.hasAttribute('onclick')).toBe(false)
    expect(view.container.querySelector('th')?.getAttribute('rowspan')).toBe('2')
    expect(view.container.querySelector('td')?.getAttribute('colspan')).toBe('2')
    expect(view.container.querySelectorAll('.katex')).toHaveLength(5)
    const table = view.container.querySelector('table')!
    expect(table.querySelectorAll('.katex')).toHaveLength(4)
    expect(table.textContent).not.toContain('$x + y$')
    expect(table.textContent).not.toContain('\\(a / b\\)')
    expect(table.textContent).not.toContain('$$E=mc^2$$')
    expect(table.textContent).not.toContain('\\[z^2\\]')
    expect(table.querySelector('code')?.textContent).toBe('$raw$')
    expect(table.textContent).toContain('Price $100')
    expect(table.textContent).toContain('unfinished $q')
    expect(view.container.querySelector('script')).toBeNull()
    expect(view.getByText('unsafe').hasAttribute('href')).toBe(false)
    expect(view.container.textContent).toContain('<12>')
  })

  it.each([true, false])('keeps panels together before the caption with PDF available = %s', async pdf => {
    const blocks = [
      { ...block('chart-a', '![](images/a.jpg)  \n(a)'), annotationKey: 'content:1' },
      { ...block('chart-b', '![](images/b.jpg)  \n(b)  \noriginal legend'), annotationKey: 'content:2', order: 1 },
      { ...block('caption', '图 4：模型比较。'), annotationKey: 'content:3', order: 2 }
    ]
    const group: ReaderFigureGroup = {
      id: 'figure-4',
      pageIndex: 0,
      cropBox: [10, 20, 500, 300],
      pageSize: [612, 792],
      mappingIds: ['chart-a', 'chart-b', 'caption'],
      assetSources: ['images/a.jpg', 'images/b.jpg'],
      captionMappingId: 'caption',
      fallbackLegendText: 'original legend',
      status: 'complete',
      reason: 'test fixture',
      members: [
        { mappingId: 'chart-a', bbox: [10, 20, 250, 300], kind: 'asset', sourceAsset: 'images/a.jpg', sourceText: '' },
        { mappingId: 'chart-b', bbox: [260, 20, 500, 300], kind: 'asset', sourceAsset: 'images/b.jpg', sourceText: '' },
        { mappingId: 'label', bbox: [10, 20, 250, 300], kind: 'supporting', sourceText: '(a)' },
        { mappingId: 'legend', bbox: [260, 20, 500, 300], kind: 'supporting', sourceText: 'original legend' }
      ],
      ownerBlockIndex: 0,
      captionBlockIndex: 2,
      memberBlockIndexes: [0, 1, 2],
      captionMarkdown: '图 4：模型比较。'
    }
    // The crop is ready on first render, which unmounts the source images the pane still waits on;
    // they are cached local assets here, so they count as decoded without a load event.
    Object.defineProperty(HTMLImageElement.prototype, 'complete', { configurable: true, get: () => true })
    const view = render(
      <MarkdownPane
        active
        blocks={blocks}
        assetBaseUrl="copilotix-asset://task/"
        pdfUrl={pdf ? 'copilotix-asset://task/original.pdf' : undefined}
        figureGroups={[group]}
        taskId="task"
        view="translated"
        annotations={[]}
        highlightColor="yellow"
        onHighlightColorChange={() => undefined}
        onReplaceAnnotations={async () => undefined}
        selection={null}
        onSelect={() => undefined}
      />
    )
    await waitFor(() => expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('ready'))
    if (!pdf) {
      const panels = view.container.querySelectorAll<HTMLImageElement>('.reader-figure-mosaic img')
      expect(Array.from(panels, panel => panel.src)).toEqual(['copilotix-asset://task/images/a.jpg', 'copilotix-asset://task/images/b.jpg'])
      expect(view.container.querySelectorAll('.markdown-body img')).toHaveLength(2)
      expect(view.container.querySelector('.reader-figure-snapshot')).toBeNull()
      expect(view.container.querySelector('.reader-figure-caption')?.textContent).toBe('图 4：模型比较。')
      return
    }
    const snapshot = view.container.querySelector('.reader-figure-snapshot')!
    const caption = view.container.querySelector('.reader-figure-caption')!
    expect(view.container.querySelectorAll('.reader-figure-snapshot')).toHaveLength(1)
    expect(caption.textContent).toBe('图 4：模型比较。')
    expect(snapshot.compareDocumentPosition(caption) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(view.container.querySelectorAll('.markdown-body img')).toHaveLength(0)
  })

  it('preserves pending/failed sources, mixed prose, unrelated images and annotation text when a crop becomes ready', async () => {
    figureMock.initial = 'pending'
    const blocks = [
      { ...block('a', 'Before text.\n\n![](images/a.jpg)  \n(a)\n\n![Other](images/other.jpg)\n\nAfter text.'), mappingIds: ['a', 'prose', 'other'], annotationKey: 'content:0' },
      { ...block('caption', '图 1：第一段。\n\n完整第二段。'), annotationKey: 'content:1' }
    ]
    const group: ReaderFigureGroup = {
      id: 'mixed', pageIndex: 0, cropBox: [10, 20, 500, 300], pageSize: [612, 792],
      mappingIds: ['a', 'caption'], assetSources: ['a.jpg'], captionMappingId: 'caption',
      captionBlockPosition: '0-caption', status: 'complete', reason: 'fixture',
      members: [{ mappingId: 'a', kind: 'supporting', bbox: [10, 20, 20, 30], sourceText: '(a)' }],
      fallbackLegendText: '', ownerBlockIndex: 0, captionBlockIndex: 1, memberBlockIndexes: [0, 1],
      captionMarkdown: '图 1：第一段。\n\n完整第二段。'
    }
    const menuSelect = vi.fn(), select = vi.fn()
    const blockMenu = { items: () => [{ key: 'figure-pdf', label: '在 PDF 中查看' }], onSelect: menuSelect }
    const view = render(<MarkdownPane active blocks={blocks} figureGroups={[group]} pdfUrl="copilotix-asset://task/original.pdf"
      assetBaseUrl="copilotix-asset://task/" taskId="task" view="original" annotations={[]} highlightColor="yellow"
      onHighlightColorChange={() => undefined} onReplaceAnnotations={async () => undefined} selection={null}
      onSelect={select} blockMenu={blockMenu} />)
    // Sources and unrelated images decode before the overview is prepared.
    for (const image of view.container.querySelectorAll<HTMLImageElement>('article img')) {
      Object.defineProperty(image, 'complete', { configurable: true, value: true })
      fireEvent.load(image)
    }
    await waitFor(() => expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('preparing'))
    expect(view.container.querySelector('article')?.getAttribute('aria-hidden')).toBe('true')
    const before = collectAnnotationBlockTexts(view.container.querySelector('article')!)
    expect(view.container.querySelectorAll('article img')).toHaveLength(2)
    act(() => figureMock.notify?.('failed'))
    await waitFor(() => expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('ready'))
    expect(view.container.querySelectorAll('article img')).toHaveLength(2)
    // No standing buttons under the figure; its actions are in the right-click menu.
    expect(view.container.querySelector('.reader-figure-action')).toBeNull()
    fireEvent.contextMenu(view.container.querySelector('[data-annotation-block-key="content:0"]')!.closest('.markdown-block')!)
    fireEvent.click(view.getByRole('menuitem', { name: '在 PDF 中查看' }))
    expect(menuSelect).toHaveBeenCalledWith('figure-pdf', expect.objectContaining({ annotationKey: 'content:0' }), [group])
    expect(view.queryByRole('menu')).toBeNull()
    expect(select).not.toHaveBeenCalled()
    act(() => figureMock.notify?.('ready'))
    expect(view.container.querySelectorAll('article img')).toHaveLength(1)
    expect(view.getByText('Before text.')).toBeTruthy()
    expect(view.getByText('After text.')).toBeTruthy()
    expect(view.getByText('完整第二段。')).toBeTruthy()
    expect(view.container.querySelector('[data-annotation-block-key="content:0"]')?.getAttribute('data-block-ids')).toBe('a caption prose other')
    expect(collectAnnotationBlockTexts(view.container.querySelector('article')!)).toEqual(before)
  })

  it('preserves shared captions, failed sources and annotation text while two figures finish independently', async () => {
    figureMock.initial = 'pending'
    Object.defineProperty(HTMLImageElement.prototype, 'complete', { configurable: true, get: () => true })
    const blocks = [{ ...block('a', '![](a.jpg)'), annotationKey: 'one' },
      { ...block('c1', 'Figure 1: First.\n![](b.jpg)'), annotationKey: 'shared' },
      { ...block('c2', '![](c.jpg)\nFigure 2: Second.'), annotationKey: 'two' }]
    const make = (id: string, assets: string[], owner: number, caption: number, indexes: number[]): ReaderFigureGroup => ({
      id, assetSources: assets, ownerBlockIndex: owner, captionBlockIndex: caption, memberBlockIndexes: indexes,
      pageIndex: 0, pageSize: [612, 792], cropBox: [50, 50, 450, 150], mappingIds: id === 'first' ? ['a','c1'] : ['b','c','c2'],
      captionMappingId: id === 'first' ? 'c1' : 'c2', captionMarkdown: '', fallbackLegendText: '', status: 'complete', reason: 'fixture', members: []
    })
    const view = render(<MarkdownPane active blocks={blocks} figureGroups={[make('first',['a.jpg'],0,1,[0,1]),make('second',['b.jpg','c.jpg'],2,2,[1,2])]}
      pdfUrl="copilotix-asset://task/original.pdf" assetBaseUrl="copilotix-asset://task/" taskId="task" view="original" annotations={[]}
      highlightColor="yellow" onHighlightColorChange={() => undefined} onReplaceAnnotations={async () => undefined} selection={null} onSelect={() => undefined} />)
    const article = view.container.querySelector('article')!
    const before = collectAnnotationBlockTexts(article)
    expect(article.querySelectorAll('img')).toHaveLength(3)
    expect(article.querySelectorAll('p.reader-figure-hidden-source')).toHaveLength(0)
    act(() => figureMock.callbacks.get('first')?.('ready'))
    expect(article.querySelectorAll('img')).toHaveLength(2)
    act(() => figureMock.callbacks.get('second')?.('failed'))
    await waitFor(() => expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('ready'))
    expect(article.textContent).toContain('Figure 1: First.')
    expect(article.textContent).toContain('Figure 2: Second.')
    expect(article.querySelectorAll('img')).toHaveLength(2)
    act(() => figureMock.callbacks.get('second')?.('ready'))
    expect(article.querySelectorAll('img')).toHaveLength(0)
    expect(article.querySelectorAll('.reader-figure-snapshot')).toHaveLength(2)
    expect(collectAnnotationBlockTexts(article)).toEqual(before)
  })

  it('uses instant PDF navigation without feeding the synthetic scroll back into selection', async () => {
    const onSelect = vi.fn()
    scrollIntoView.mockImplementation(function (this: HTMLElement) {
      const scroller = this.closest('.markdown-scroll')
      if (scroller) fireEvent.scroll(scroller)
    })
    const selection: BlockSelection = { mappingId: 'target', origin: 'pdf', blockPosition: '0-1' }
    const view = renderPane(
      [block('start', 'Start'), block('target', 'Target')],
      selection,
      onSelect
    )

    await waitFor(() => expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('ready'))
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled())
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'instant', block: 'center' })
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('cancels a pending passive-scroll selection when a Markdown block is clicked', async () => {
    const onSelect = vi.fn()
    const view = renderPane(
      [block('start', 'Start'), block('target', 'Target')],
      null,
      onSelect
    )
    const scroller = view.container.querySelector('.markdown-scroll')!
    const target = view.container.querySelector<HTMLElement>('[data-block-ids="target"]')!
    await waitFor(() => expect(scroller.getAttribute('data-render-state')).toBe('ready'))

    fireEvent.scroll(scroller)
    fireEvent.click(target)
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect).toHaveBeenLastCalledWith({ mappingId: 'target', origin: 'markdown' })
  })

  it('keeps drag reordering and reset, without up/down menu actions', async () => {
    const move = vi.fn(), reset = vi.fn(), select = vi.fn()
    const blocks = ['First', 'Second', 'Third'].map((text, index) => ({ ...block(`m${index}`, text), annotationKey: `content:${index}`, contentIndex: index, order: index }))
    const view = render(<MarkdownPane active blocks={blocks} assetBaseUrl="copilotix-asset://task/" taskId="task" view="original" annotations={[]}
      highlightColor="yellow" onHighlightColorChange={() => undefined} onReplaceAnnotations={async () => undefined} selection={null} onSelect={select}
      blockMenu={{ items: () => [], onSelect: vi.fn() }} blockMove={{ move, reset, ordered: true }} />)
    await waitFor(() => expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('ready'))
    const third = view.getByText('Third')
    const pointer = (type: string, y: number) => new MouseEvent(type, { bubbles: true, button: 0, clientX: 10, clientY: y })
    // Moving before the hold time is a text selection: nothing is picked up.
    third.dispatchEvent(pointer('pointerdown', 50))
    window.dispatchEvent(pointer('pointermove', 80))
    await new Promise(resolve => setTimeout(resolve, REORDER_HOLD_MS + 50))
    window.dispatchEvent(pointer('pointerup', 80))
    expect(view.container.querySelector('.markdown-reordering')).toBeNull()
    // Held still, the block is picked up, then dropped at the nearest gap (all at y=0 in jsdom: the top).
    third.dispatchEvent(pointer('pointerdown', 50))
    await new Promise(resolve => setTimeout(resolve, REORDER_HOLD_MS + 50))
    expect(view.container.querySelector('.markdown-reordering')).not.toBeNull()
    expect(view.container.querySelector('[data-reorder-source]')?.textContent).toBe('Third')
    window.dispatchEvent(pointer('pointermove', 0))
    window.dispatchEvent(pointer('pointerup', 0))
    expect(move).toHaveBeenCalledWith([2], 0)
    expect(view.container.querySelector('.markdown-reordering, [data-reorder-source]')).toBeNull()
    // The click that ends the drag does not select the block under it.
    fireEvent.click(third)
    expect(select).not.toHaveBeenCalled()
    // Only resetting an existing order remains in the menu.
    fireEvent.contextMenu(view.getByText('Second'))
    expect(view.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['恢复原始顺序'])
    fireEvent.click(view.getByRole('menuitem', { name: '恢复原始顺序' }))
    expect(reset).toHaveBeenCalledOnce()
    expect(move).toHaveBeenCalledTimes(1)
  })

  it('renders supplemental HTML as display-only gray content', async () => {
    const onSelect = vi.fn()
    const supplement: ReaderBlock = {
      role: 'footnote',
      markdown: '',
      text: '<sub>*</sub>. Equal contribution.',
      mappingIds: [],
      pageIndex: 0,
      order: 1
    }
    const view = renderPane([supplement], null, onSelect)
    await waitFor(() => expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('ready'))

    const footnote = view.container.querySelector<HTMLElement>('[data-reader-role="footnote"]')!
    expect(footnote.querySelector('sub')?.textContent).toBe('*')
    expect(footnote.textContent).toContain('Equal contribution.')
    expect(footnote.hasAttribute('data-block-ids')).toBe(false)
    fireEvent.click(footnote)
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('refuses PDF navigation when a mapping id belongs to multiple Markdown elements', async () => {
    const onSelect = vi.fn()
    const view = renderPane(
      [block('ambiguous', 'First'), block('ambiguous', 'Second')],
      { mappingId: 'ambiguous', origin: 'pdf' },
      onSelect
    )
    await waitFor(() => expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('ready'))
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(scrollIntoView).not.toHaveBeenCalled()
    for (const element of view.container.querySelectorAll<HTMLElement>('[data-block-ids="ambiguous"]')) {
      fireEvent.click(element)
    }
    fireEvent.scroll(view.container.querySelector('.markdown-scroll')!)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('annotates a cross-block selection, changes the current color without applying it, and exposes chat payloads', async () => {
    const onReplaceAnnotations = vi.fn().mockResolvedValue(undefined)
    const onAddToChat = vi.fn()
    const annotationBlocks: ReaderBlock[] = [
      { ...block('first', 'Alpha'), annotationKey: 'content:0' },
      { role: 'page-divider', markdown: '', text: '第 1 页', mappingIds: [], pageIndex: 0, order: 0.5 },
      { ...block('second', 'Bravo'), annotationKey: 'content:1', order: 1 }
    ]
    function Harness(): React.JSX.Element {
      const [color, setColor] = React.useState<'yellow' | 'green' | 'blue' | 'pink' | 'purple'>('yellow')
      return (
        <MarkdownPane
          active
          blocks={annotationBlocks}
          assetBaseUrl="copilotix-asset://task/"
          taskId="task"
          view="original"
          annotations={[]}
          highlightColor={color}
          onHighlightColorChange={setColor}
          onReplaceAnnotations={onReplaceAnnotations}
          onAddToChat={onAddToChat}
          selection={null}
          onSelect={() => undefined}
        />
      )
    }
    const view = render(<Harness />)
    await waitFor(() => expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('ready'))
    selectBetween(view.getByText('Alpha').firstChild!, 1, view.getByText('Bravo').firstChild!, 3)
    document.dispatchEvent(new Event('selectionchange'))

    const toolbar = await view.findByRole('toolbar', { name: '文本标注' })
    expect(toolbar.querySelectorAll(':scope > button')).toHaveLength(3) // no note tool without onSaveNote
    fireEvent.contextMenu(view.getByRole('button', { name: '荧光笔高亮' }))
    expect(view.getAllByRole('option')).toHaveLength(5)
    fireEvent.click(view.getByRole('option', { name: '选择蓝色' }))
    expect(onReplaceAnnotations).not.toHaveBeenCalled()
    expect(view.getByRole('button', { name: '荧光笔高亮' }).querySelector<HTMLElement>('.anticon')?.style.color).toBe('rgb(100, 168, 232)')

    fireEvent.click(view.getByRole('button', { name: '荧光笔高亮' }))
    await waitFor(() => expect(onReplaceAnnotations).toHaveBeenCalledTimes(1))
    const saved = onReplaceAnnotations.mock.calls[0]![0]
    expect(saved.map((annotation: { blockKey: string; quote: string; color: string }) =>
      [annotation.blockKey, annotation.quote, annotation.color])).toEqual([
      ['content:0', 'lpha', 'blue'],
      ['content:1', 'Bra', 'blue']
    ])

    selectBetween(view.getByText('Alpha').firstChild!, 0, view.getByText('Alpha').firstChild!, 5)
    document.dispatchEvent(new Event('selectionchange'))
    fireEvent.click(await view.findByRole('button', { name: '添加到对话' }))
    expect(onAddToChat).toHaveBeenCalledWith(expect.objectContaining({
      taskId: 'task',
      view: 'original',
      text: 'Alpha'
    }))
  })

  it('writes a sticky note on a selection, then reopens, edits and deletes it from its quill', async () => {
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: () => [{ top: 120, right: 220, bottom: 144, left: 100, width: 120, height: 24 }]
    })
    const saved: ReaderNote[] = []
    const deleted: string[] = []
    function Harness(): React.JSX.Element {
      const [notes, setNotes] = React.useState<ReaderNote[]>([])
      return (
        <MarkdownPane
          active
          blocks={[{ ...block('first', 'Alpha beta'), annotationKey: 'content:0' }]}
          assetBaseUrl="copilotix-asset://task/"
          taskId="task"
          view="translated"
          annotations={[]}
          highlightColor="yellow"
          onHighlightColorChange={() => undefined}
          onReplaceAnnotations={async () => undefined}
          notes={notes}
          onSaveNote={async (note) => { saved.push(note); setNotes(items => [...items.filter(item => item.id !== note.id), note]) }}
          onDeleteNote={async (id) => { deleted.push(id); setNotes(items => items.filter(item => item.id !== id)) }}
          selection={null}
          onSelect={() => undefined}
        />
      )
    }
    const view = render(<Harness />)
    await waitFor(() => expect(view.container.querySelector('.markdown-scroll')?.getAttribute('data-render-state')).toBe('ready'))
    selectBetween(view.getByText('Alpha beta').firstChild!, 6, view.getByText('Alpha beta').firstChild!, 10)
    document.dispatchEvent(new Event('selectionchange'))
    fireEvent.click(await view.findByRole('button', { name: '写笔记' }))

    const card = await view.findByRole('dialog', { name: '新建笔记' })
    expect(card.textContent).toContain('beta')
    fireEvent.change(view.getByRole('textbox', { name: '笔记内容' }), { target: { value: '  第一条笔记  ' } })
    fireEvent.click(view.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(view.queryByRole('dialog')).toBeNull())
    expect(saved[0]).toMatchObject({ view: 'translated', body: '第一条笔记', anchors: [{ blockKey: 'content:0', startOffset: 6, endOffset: 10, quote: 'beta', prefix: 'Alpha ', suffix: '' }] })

    fireEvent.click(await view.findByRole('button', { name: '查看笔记' }))
    const input = await view.findByRole('textbox', { name: '笔记内容' })
    expect((input as HTMLTextAreaElement).value).toBe('第一条笔记')
    fireEvent.change(input, { target: { value: '改过的笔记' } })
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true })
    await waitFor(() => expect(saved).toHaveLength(2))
    expect(saved[1]).toMatchObject({ id: saved[0]!.id, body: '改过的笔记', createdAt: saved[0]!.createdAt })

    fireEvent.click(await view.findByRole('button', { name: '查看笔记' }))
    fireEvent.click(await view.findByRole('button', { name: '删除' }))
    fireEvent.click(view.getByRole('button', { name: '确认删除' }))
    await waitFor(() => expect(deleted).toEqual([saved[0]!.id]))
    await waitFor(() => expect(view.queryByRole('button', { name: '查看笔记' })).toBeNull())
  })
})

function selectBetween(startNode: Node, startOffset: number, endNode: Node, endOffset: number): void {
  const selection = window.getSelection()!
  selection.removeAllRanges()
  const range = document.createRange()
  range.setStart(startNode, startOffset)
  range.setEnd(endNode, endOffset)
  selection.addRange(range)
}

function block(mappingId: string, markdown: string): ReaderBlock {
  return { role: 'content', markdown, mappingIds: [mappingId], order: 0 }
}

function renderPane(
  blocks: ReaderBlock[],
  selection: BlockSelection | null,
  onSelect: (selection: BlockSelection) => void
): ReturnType<typeof render> {
  return render(
    <MarkdownPane
      active
      blocks={blocks}
      assetBaseUrl="copilotix-asset://task/"
      taskId="task"
      view="original"
      annotations={[]}
      highlightColor="yellow"
      onHighlightColorChange={() => undefined}
      onReplaceAnnotations={async () => undefined}
      selection={selection}
      onSelect={onSelect}
    />
  )
}
