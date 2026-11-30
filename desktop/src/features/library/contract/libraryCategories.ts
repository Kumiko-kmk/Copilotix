/**
 * Library categories: papers grouped by what they are about, for the 文库 columns. Computed in
 * the Utility from local text (no model call) and named from the AI file cards when papers have
 * them. Paged like every list that grows with the library (docs/ARCHITECTURE_ZH.md 平台層執行契約).
 */
import { z } from 'zod'

export const LIBRARY_CATEGORY_PAGE_SIZE = 200
export const CATEGORY_NAME_MAX = 24
/** Each paper reports this many most-related papers: a full mesh up to 33 papers, the strongest ties beyond. */
export const LIBRARY_LINKS_PER_PAPER = 32
/** Relatedness travels as an integer: cosine similarity × this scale. */
export const LIBRARY_LINK_SCALE = 1000
/** The single category of a library too small or too uniform to split. */
export const ALL_PAPERS_NAME = '全部论文'
/** Newly imported papers wait here until their parse and translation end, then join a content group. */
export const PROCESSING_CATEGORY = { id: 'processing', name: '处理队列' } as const
const PROCESSING_STATUSES: ReadonlySet<string> = new Set(['queued', 'uploading', 'parsing', 'translating'])
export function isProcessingStatus(status: string): boolean {
  return PROCESSING_STATUSES.has(status)
}

export const libraryCategoriesRequestSchema = z.object({
  /** Offset into the membership list of the revision being read. */
  after: z.number().int().min(0).max(10_000_000).optional()
}).strict()
export type LibraryCategoriesRequest = z.infer<typeof libraryCategoriesRequestSchema>

export const libraryCategorySchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,64}$/u),
  name: z.string().trim().min(1).max(CATEGORY_NAME_MAX),
  /** Where the name came from: an AI file card's field, distinctive words, still processing, or not yet classifiable. */
  named: z.enum(['brief', 'terms', 'processing', 'pending']),
  size: z.number().int().nonnegative()
}).strict()
export type LibraryCategory = z.infer<typeof libraryCategorySchema>

export const libraryCategoriesPageSchema = z.object({
  /** Changes whenever papers, their text or their file cards change; pages of one revision fit together. */
  revision: z.string().regex(/^[0-9a-f]{16}$/u),
  categories: z.array(libraryCategorySchema).max(500),
  /** Ordered by category, then by rank (most typical paper first). */
  items: z.array(z.object({
    documentId: z.uuid(),
    category: z.number().int().nonnegative(),
    rank: z.number().int().nonnegative(),
    /** Most related papers first, as [position in the revision's whole item list, scaled similarity]. */
    links: z.array(z.tuple([z.number().int().nonnegative(), z.number().int().min(1).max(LIBRARY_LINK_SCALE)])).max(LIBRARY_LINKS_PER_PAPER).optional()
  }).strict()).max(LIBRARY_CATEGORY_PAGE_SIZE),
  next: z.number().int().nonnegative().nullable()
}).strict()
export type LibraryCategoriesPage = z.infer<typeof libraryCategoriesPageSchema>

/** A whole revision, assembled from its pages by the renderer. */
export interface LibraryCategories {
  revision: string
  categories: Array<LibraryCategory & { paperIds: string[] }>
  /** Pairwise content relatedness (cosine similarity, 0–1); each pair appears once. */
  links: Array<{ a: string; b: string; weight: number }>
}
