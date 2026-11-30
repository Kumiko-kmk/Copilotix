import { LIBRARY_LINK_SCALE, type LibraryCategories, type LibraryCategoriesPage } from '../../contract/libraryCategories'

/**
 * Reads every page of the current categories revision. If the library changes between pages the
 * revision changes too, and reading starts over (at most three times).
 */
export async function loadLibraryCategories(read: (request: { after?: number }) => Promise<LibraryCategoriesPage> = (request) => window.copilotix.libraryCategories(request)): Promise<LibraryCategories> {
  for (let attempt = 0; attempt < 3; attempt++) {
    let page = await read({})
    const revision = page.revision
    const { categories } = page
    const items = [...page.items]
    while (page.next !== null && page.revision === revision) {
      page = await read({ after: page.next })
      items.push(...page.items)
    }
    if (page.revision !== revision) continue
    const pairs = new Map<string, { a: string; b: string; weight: number }>()
    for (const item of items) {
      for (const [position, scaled] of item.links ?? []) {
        const other = items[position]?.documentId
        if (!other || other === item.documentId) continue
        const [a, b] = item.documentId < other ? [item.documentId, other] : [other, item.documentId]
        const weight = scaled / LIBRARY_LINK_SCALE
        const key = `${a}|${b}`
        if ((pairs.get(key)?.weight ?? 0) < weight) pairs.set(key, { a, b, weight })
      }
    }
    return {
      revision,
      links: [...pairs.values()],
      categories: categories.map((category, index) => ({
        ...category,
        paperIds: items.filter((item) => item.category === index).sort((a, b) => a.rank - b.rank).map((item) => item.documentId)
      }))
    }
  }
  throw new Error('文库分类在读取过程中持续变化')
}
