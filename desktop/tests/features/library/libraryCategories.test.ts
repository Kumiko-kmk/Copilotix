import { describe, expect, it, vi } from 'vitest'
import { analyzeLibrary, categoryTerms, classifyLibrary, type CategorySource } from '../../../src/features/library/utility/libraryCategories'
import { LibraryCategoryService } from '../../../src/features/library/utility/libraryCategoryService'
import { loadLibraryCategories } from '../../../src/features/library/renderer/archive/libraryCategoriesClient'
import { libraryCategoriesPageSchema, LIBRARY_CATEGORY_PAGE_SIZE, type LibraryCategoriesPage } from '../../../src/features/library/contract/libraryCategories'

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TOPICS = {
  operators: '神经算子 求解 偏微分方程 傅里叶 算子学习 边界条件 网格 泛化 流体 物理信息',
  attention: '注意力 机制 序列 翻译 编码器 解码器 自注意力 位置编码 词元 语言',
  diffusion: '扩散 去噪 采样 生成模型 噪声 图像 似然 变分 马尔可夫链 先验'
} as const

function source(n: number, topic: keyof typeof TOPICS, extra = '', area: string | null = null): CategorySource {
  // Each paper repeats its topic words and adds a few of its own, as real papers do.
  return { id: id(n), createdAt: `2026-10-${String(n).padStart(2, '0')}T00:00:00.000Z`, terms: categoryTerms(`${TOPICS[topic]} ${TOPICS[topic]} ${extra} 论文${n}专有术语${n}`), area }
}

describe('library categories', () => {
  it('tokenises Chinese words and Latin words, without formulas or LaTeX commands', () => {
    const terms = categoryTerms('Transformer 使用自注意力机制。$\\mathbf{x}$ \\lambda 傅里叶神经算子')
    expect(terms.has('transformer')).toBe(true)
    expect(terms.has('注意力')).toBe(true)
    expect([...terms.keys()].some((term) => /mathbf|lambda/u.test(term))).toBe(false)
  })

  it('groups papers by content, most typical first, and names groups by shared words', () => {
    const sources = [
      ...[1, 2, 3, 4].map((n) => source(n, 'operators')),
      ...[5, 6, 7, 8].map((n) => source(n, 'attention')),
      ...[9, 10, 11, 12].map((n) => source(n, 'diffusion'))
    ]
    const categories = classifyLibrary(sources)
    expect(categories).toHaveLength(3)
    const groupOf = (n: number) => categories.findIndex((category) => category.paperIds.includes(id(n)))
    expect(new Set([1, 2, 3, 4].map(groupOf)).size).toBe(1)
    expect(new Set([5, 6, 7, 8].map(groupOf)).size).toBe(1)
    expect(groupOf(1)).not.toBe(groupOf(5))
    expect(categories.every((category) => category.named === 'terms' && category.name.length <= 24)).toBe(true)
    expect(new Set(categories.map((category) => category.name)).size).toBe(3)
  })

  it('names a group after its file cards when they have one, and keeps unreadable papers aside', () => {
    const sources = [
      ...[1, 2, 3].map((n) => source(n, 'operators', '', n === 2 ? '神经算子与偏微分方程' : null)),
      ...[4, 5, 6].map((n) => source(n, 'attention')),
      { id: id(7), createdAt: '2026-10-07T00:00:00.000Z', terms: null, area: null }
    ]
    const categories = classifyLibrary(sources)
    expect(categories.find((category) => category.paperIds.includes(id(1)))).toMatchObject({ name: '神经算子与偏微分方程', named: 'brief' })
    expect(categories.at(-1)).toMatchObject({ id: 'pending', name: '待分类', named: 'pending', paperIds: [id(7)] })
  })

  it('keeps processing papers out of the grouping and in their own 处理队列 before 待分类', () => {
    const settled = [...[1, 2, 3, 4].map((n) => source(n, 'operators')), ...[5, 6, 7, 8].map((n) => source(n, 'attention'))]
    const unread = { id: id(9), createdAt: '2026-10-09T00:00:00.000Z', terms: null, area: null }
    // A queued paper whose text is already readable must still not pull on the other papers' groups.
    const queued = [{ ...source(10, 'diffusion'), processing: true }, { ...source(11, 'operators'), processing: true }, { id: id(12), createdAt: '2026-10-12T00:00:00.000Z', terms: null, area: null, processing: true }]
    const without = classifyLibrary([...settled, unread])
    const withQueue = classifyLibrary([...settled, unread, ...queued])
    expect(withQueue.filter((category) => category.named === 'terms')).toEqual(without.filter((category) => category.named === 'terms'))
    expect(withQueue.at(-2)).toMatchObject({ id: 'processing', name: '处理队列', named: 'processing', paperIds: [id(12), id(11), id(10)] })
    expect(withQueue.at(-1)).toMatchObject({ id: 'pending', paperIds: [id(9)] })
  })

  it('shows only 处理队列 while the first papers of a library are still processing', () => {
    expect(classifyLibrary([{ ...source(1, 'operators'), processing: true }])).toEqual([{ id: 'processing', name: '处理队列', named: 'processing', paperIds: [id(1)] }])
  })

  it('keeps a tiny library in one 全部论文 category, newest first like the interim view', () => {
    const categories = classifyLibrary([source(1, 'operators', '', '神经算子'), source(2, 'attention')])
    expect(categories).toHaveLength(1)
    expect(categories[0]).toMatchObject({ name: '全部论文', paperIds: [id(2), id(1)] })
  })

  it('pages one revision and re-reads only papers whose text changed', async () => {
    const summaries = Array.from({ length: 450 }, (_, index) => ({ id: id(index + 1), createdAt: '2026-10-01T00:00:00.000Z', workflow: { status: 'completed' } }))
    const revisions = new Map(summaries.map((summary) => [summary.id, 'r1']))
    const store = {
      categoryMeta: vi.fn(async (documentId: string) => ({ revision: revisions.get(documentId)!, readable: true, translated: true, area: null })),
      categoryText: vi.fn(async (documentId: string) => TOPICS[(['operators', 'attention', 'diffusion'] as const)[Number(documentId.slice(-3)) % 3]!] + documentId)
    }
    const repository = { listDocumentSummaries: () => summaries as never }
    const service = new LibraryCategoryService(() => store, () => repository)
    const signal = new AbortController().signal
    const first = await service.page(0, signal)
    expect(libraryCategoriesPageSchema.parse(first)).toEqual(first)
    expect(first.items).toHaveLength(LIBRARY_CATEGORY_PAGE_SIZE)
    const second = await service.page(first.next!, signal)
    const third = await service.page(second.next!, signal)
    expect(third.next).toBeNull()
    expect([...first.items, ...second.items, ...third.items].map((item) => item.documentId).sort()).toEqual(summaries.map((summary) => summary.id).sort())
    expect(store.categoryText).toHaveBeenCalledTimes(450)
    revisions.set(id(1), 'r2')
    const changed = await service.page(0, signal)
    expect(store.categoryText).toHaveBeenCalledTimes(451)
    expect(changed.revision).not.toBe(first.revision)
  })

  it('holds a new paper in 处理队列 through parsing and translation, then classifies it once', async () => {
    const summaries = [
      ...Array.from({ length: 8 }, (_, index) => ({ id: id(index + 1), createdAt: '2026-10-01T00:00:00.000Z', workflow: { status: 'completed' } })),
      { id: id(9), createdAt: '2026-10-02T00:00:00.000Z', workflow: { status: 'parsing' } }
    ]
    const meta = new Map(summaries.map((summary) => [summary.id, { revision: 'r1', readable: true, translated: true, area: null }]))
    meta.set(id(9), { revision: 'none', readable: false, translated: false, area: null })
    const store = {
      categoryMeta: vi.fn(async (documentId: string) => meta.get(documentId)!),
      categoryText: vi.fn(async (documentId: string) => (Number(documentId.slice(-3)) % 2 ? TOPICS.operators : TOPICS.attention) + documentId)
    }
    const service = new LibraryCategoryService(() => store, () => ({ listDocumentSummaries: () => summaries as never }))
    const signal = new AbortController().signal
    const queuedPage = await service.page(0, signal)
    expect(queuedPage.categories.at(-1)).toMatchObject({ id: 'processing', name: '处理队列', size: 1 })
    expect(store.categoryText).not.toHaveBeenCalledWith(id(9), expect.anything())

    // Parsed, now translating: the original text exists, but the groups and revision do not move.
    summaries[8]!.workflow.status = 'translating'
    meta.set(id(9), { revision: 'parsed', readable: true, translated: false, area: null })
    const translating = await service.page(0, signal)
    expect(translating.revision).toBe(queuedPage.revision)
    expect(store.categoryText).not.toHaveBeenCalledWith(id(9), expect.anything())

    summaries[8]!.workflow.status = 'completed'
    meta.set(id(9), { revision: 'translated', readable: true, translated: true, area: null })
    const done = await service.page(0, signal)
    expect(done.revision).not.toBe(queuedPage.revision)
    expect(done.categories.some((category) => category.id === 'processing')).toBe(false)
    expect(store.categoryText).toHaveBeenCalledWith(id(9), signal)
    const category = done.items.find((item) => item.documentId === id(9))!.category
    expect(done.categories[category]!.named).toBe('terms')

    // Retranslating one paragraph keeps a finished paper where it is.
    summaries[0]!.workflow.status = 'translating'
    const retranslating = await service.page(0, signal)
    expect(retranslating.revision).toBe(done.revision)
    expect(retranslating.categories.some((item) => item.id === 'processing')).toBe(false)
  })

  it('rates papers on the same topic as more related than papers on different topics', () => {
    const sources = [...[1, 2, 3, 4].map((n) => source(n, 'operators')), ...[5, 6, 7, 8].map((n) => source(n, 'attention'))].map((item, index) => ({ ...item, terms: categoryTerms(`${[...item.terms!.keys()].join(' ')} 共享词汇 跨领域 ${index % 2 ? '通用表述' : '常见说法'}`) }))
    const { related } = analyzeLibrary(sources)
    const ties = related.get(id(1))!
    expect(ties.slice(0, 3).map(([other]) => other).sort()).toEqual([id(2), id(3), id(4)])
    expect(ties.every(([, weight]) => weight > 0 && weight <= 1 + 1e-9)).toBe(true)
    expect(ties.map(([, weight]) => weight)).toEqual(ties.map(([, weight]) => weight).sort((a, b) => b - a))
  })

  it('caps each paper at 32 ties and sends them through pages by whole-list position', async () => {
    const summaries = Array.from({ length: 80 }, (_, index) => ({ id: id(index + 1), createdAt: '2026-10-01T00:00:00.000Z', workflow: { status: 'completed' } }))
    const store = {
      categoryMeta: vi.fn(async () => ({ revision: 'r1', readable: true, translated: true, area: null })),
      // Forty papers per topic: each has more related papers than the cap.
      categoryText: vi.fn(async (documentId: string) => `${Number(documentId.slice(-3)) % 2 ? TOPICS.operators : TOPICS.attention} ${documentId.slice(-3)}专有`)
    }
    const service = new LibraryCategoryService(() => store, () => ({ listDocumentSummaries: () => summaries as never }))
    const signal = new AbortController().signal
    const page = await service.page(0, signal)
    expect(libraryCategoriesPageSchema.parse(page)).toEqual(page)
    expect(Math.max(...page.items.map((item) => item.links?.length ?? 0))).toBe(32)
    const loaded = await loadLibraryCategories((request) => service.page(request.after ?? 0, signal))
    expect(loaded.links.length).toBeGreaterThan(0)
    expect(new Set(loaded.links.map((link) => `${link.a}|${link.b}`)).size).toBe(loaded.links.length)
    expect(loaded.links.every((link) => link.a < link.b && link.weight > 0 && link.weight <= 1)).toBe(true)
  })

  it('assembles all pages on the renderer and restarts when the revision changes midway', async () => {
    const page = (revision: string, items: LibraryCategoriesPage['items'], next: number | null): LibraryCategoriesPage => ({
      revision, next, items, categories: [{ id: 'c-a', name: '甲', named: 'terms', size: 2 }]
    })
    const read = vi.fn()
      .mockResolvedValueOnce(page('aaaaaaaaaaaaaaaa', [{ documentId: id(2), category: 0, rank: 1 }], 1))
      .mockResolvedValueOnce(page('bbbbbbbbbbbbbbbb', [], null))
      .mockResolvedValueOnce(page('bbbbbbbbbbbbbbbb', [{ documentId: id(2), category: 0, rank: 1 }], 1))
      .mockResolvedValueOnce(page('bbbbbbbbbbbbbbbb', [{ documentId: id(1), category: 0, rank: 0 }], null))
    const result = await loadLibraryCategories(read)
    expect(result.revision).toBe('bbbbbbbbbbbbbbbb')
    expect(result.categories[0]!.paperIds).toEqual([id(1), id(2)])
  })
})
