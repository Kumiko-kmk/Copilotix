import type { DocumentSnapshot } from '@features/document/contract/documentModel'
import { createHash } from 'node:crypto'
import { documentContextChunks } from './documentContextChunks'
import type { RagChunk } from '../contract/ragChunk'
import { PAPER_CHAT_MAX_BYTES, paperContextRequestSchema, paperContextResultSchema, type PaperContext, type PaperContextRequest, type PaperEvidence } from '../contract/paperChatSchemas'
import { ragWireByteLength } from '../contract/ragSchemas'
import type { SqliteRagRepository } from './sqliteRagRepository'
import { paperSelectionText } from '@features/reader/core'
import { captionFigureKey, mentionsFigure } from '../contract/figureMentions'
import type { MarkdownEditsFile } from '@features/document/contract/markdownEdits'

export class PaperContextError extends Error {
  constructor(readonly code: string, message: string, readonly retryable = false) { super(message) }
}

/** Latin words plus Unicode CJK bigrams. Array.from preserves surrogate pairs. */
export function tokenizePaperQuery(text: string): string[] {
  const tokens: string[] = text.toLowerCase().match(/[\p{Script=Latin}\p{N}]+/gu) ?? []
  for (const run of text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu) ?? []) {
    const chars = Array.from(run)
    if (chars.length === 1) tokens.push(chars[0]!)
    else for (let i = 1; i < chars.length; i++) tokens.push(chars[i - 1]! + chars[i]!)
  }
  return tokens
}

export function rankPaperChunks(chunks: readonly RagChunk[], question: string): Array<{ index: number; score: number }> {
  const query = new Set(tokenizePaperQuery(question))
  const docs = chunks.map((chunk) => {
    const tokens = tokenizePaperQuery(chunk.sourceText)
    const frequencies = new Map<string, number>()
    for (const token of tokens) if (query.has(token)) frequencies.set(token, (frequencies.get(token) ?? 0) + 1)
    return { length: tokens.length, frequencies }
  })
  const average = docs.reduce((sum, doc) => sum + doc.length, 0) / (docs.length || 1) || 1
  const df = new Map<string, number>()
  for (const doc of docs) for (const token of doc.frequencies.keys()) df.set(token, (df.get(token) ?? 0) + 1)
  return docs.map((doc, index) => {
    let score = 0
    for (const [token, tf] of doc.frequencies) {
      const count = df.get(token)!
      const idf = Math.log(1 + (docs.length - count + 0.5) / (count + 0.5))
      score += idf * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * doc.length / average))
    }
    return { index, score }
  }).sort((a, b) => b.score - a.score || a.index - b.index)
}

const compact = (text: string): string => text.replace(/\s/gu, '')

/**
 * The reader's edit layer over indexed chunks, matched by mapping IDs: chunks of a deleted block
 * are dropped and an edited block becomes one chunk with the user's text. Chunk identities and
 * locators stay, so citations still navigate to the block.
 */
export function applyChunkEdits(chunks: readonly RagChunk[], edits: MarkdownEditsFile | null | undefined, order?: ReadonlyMap<string, number> | null): RagChunk[] {
  const entries = (edits?.blocks ?? []).filter((entry) => entry.mappingIds.length && (entry.original || entry.deletedAt))
  if (!entries.length) return inChunkOrder([...chunks], order)
  const owner = (chunk: RagChunk) => chunk.mappingIds.length ? entries.find((entry) => chunk.mappingIds.every((id) => entry.mappingIds.includes(id))) : undefined
  const replaced = new Set<(typeof entries)[number]>()
  const result: RagChunk[] = []
  for (const chunk of chunks) {
    const entry = owner(chunk)
    if (!entry) { result.push(chunk); continue }
    if (entry.deletedAt || replaced.has(entry)) continue
    replaced.add(entry)
    result.push({ ...chunk, sourceText: entry.original!.markdown })
  }
  return inChunkOrder(result, order)
}

/** The user's reading order: chunks follow their block's rank; a chunk without a mapping stays after its predecessor. */
function inChunkOrder(chunks: RagChunk[], order: ReadonlyMap<string, number> | null | undefined): RagChunk[] {
  if (!order?.size) return chunks
  let previous = -1
  const ranks = chunks.map((chunk) => {
    const own = chunk.mappingIds.map((id) => order.get(id)).find((rank) => rank !== undefined)
    previous = own ?? previous
    return previous
  })
  return chunks.map((chunk, index) => ({ chunk, rank: ranks[index]!, index }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index).map(({ chunk }) => chunk)
}
/** Mentions per figure that may claim budget ahead of the general ranking; more are reported as omitted. */
const FIGURE_MENTION_LIMIT = 24

export class PaperContextBuilder {
  constructor(private readonly rag: Pick<SqliteRagRepository, 'getDocumentKnowledge' | 'getContentRevision' | 'listChunks'>) {}

  build(raw: PaperContextRequest, signal?: AbortSignal, edits?: MarkdownEditsFile | null, order?: ReadonlyMap<string, number> | null, snapshot?: DocumentSnapshot): PaperContext {
    signal?.throwIfAborted()
    const input = paperContextRequestSchema.parse(raw)
    const knowledge = this.rag.getDocumentKnowledge(input.documentId)
    const revision = knowledge?.activeContentRevisionId ? this.rag.getContentRevision(knowledge.activeContentRevisionId) : null
    if (knowledge?.localState !== 'ready' || !revision || revision.state !== 'ready') {
      const indexing = knowledge?.localState === 'indexing' || knowledge?.localState === 'queued'
      throw new PaperContextError('CONTENT_NOT_READY', indexing ? '论文正在索引，请稍后重试' : '论文尚未建立可用索引，请先完成解析', true)
    }
    if (revision.documentId !== input.documentId) throw new PaperContextError('QUERY_SCOPE_INVALID', '论文索引范围不一致')
    if (snapshot && createHash('sha256').update(snapshot.base.markdown).digest('hex') !== revision.contentHash) throw new PaperContextError('CONTENT_NOT_READY', '文档已更新，正在等待索引', true)
    const indexed = this.rag.listChunks(revision.contentRevisionId)
    const chunks = snapshot ? documentContextChunks(snapshot, revision.contentRevisionId, indexed) : applyChunkEdits(indexed, edits, order)
    if (!chunks.length) throw new PaperContextError('INSUFFICIENT_EVIDENCE', '论文中没有找到依据')
    const mappingIndex = new Map<string, number[]>()
    chunks.forEach((chunk, index) => {
      if (chunk.contentRevisionId !== revision.contentRevisionId) throw new PaperContextError('QUERY_SCOPE_INVALID', '论文索引范围不一致')
      for (const mapping of chunk.mappingIds) {
        const indices = mappingIndex.get(mapping) ?? []
        indices.push(index)
        mappingIndex.set(mapping, indices)
      }
    })
    const pinnedIndices = new Set<number>()
    const translations = new Map<number, string[]>()
    const visible = new Map<number, string>()
    const visibleText = (index: number): string => {
      let text = visible.get(index)
      if (text === undefined) { text = compact(paperSelectionText(chunks[index]!.sourceText)); visible.set(index, text) }
      return text
    }
    for (const pin of input.pinned) {
      if (pin.contentRevisionId !== revision.contentRevisionId) throw new PaperContextError('SELECTION_STALE', '选区来源已更新，请重新选择')
      for (const fragment of pin.fragments) {
        const candidates = [...new Set(fragment.mappingIds.flatMap((id) => mappingIndex.get(id) ?? []))].sort((a, b) => a - b)
        // A translation block without a source mapping (legacy or unaligned translation) cannot
        // pin source chunks; its text still reaches the model as a user selection.
        if (pin.view === 'translated' && !candidates.length) continue
        if (!fragment.mappingIds.length || fragment.mappingIds.some((id) => !mappingIndex.has(id))) throw new PaperContextError('SELECTION_STALE', '选区无法对应当前论文')
        let matching = candidates
        if (pin.view === 'original') {
          const quote = compact(fragment.quote)
          if (!quote || !compact(pin.text).includes(quote)) throw new PaperContextError('SELECTION_STALE', '选区文本与片段不一致')
          matching = candidates.filter((i) => compact(chunks[i]!.sourceText).includes(quote))
          if (!matching.length) matching = candidates.filter((i) => visibleText(i).includes(quote))
          // A formula/paragraph can span several consecutive structural chunks.
          if (!matching.length && candidates.every((n, i) => i === 0 || n === candidates[i - 1]! + 1) && (compact(candidates.map((i) => chunks[i]!.sourceText).join('')).includes(quote) || candidates.map(visibleText).join('').includes(quote))) matching = candidates
          if (!matching.length) throw new PaperContextError('SELECTION_STALE', '选区文本不属于当前论文版本')
        }
        for (const index of matching) {
          pinnedIndices.add(index)
          if (index > 0) pinnedIndices.add(index - 1)
          if (index + 1 < chunks.length) pinnedIndices.add(index + 1)
          if (pin.view === 'translated') translations.set(index, [...new Set([...(translations.get(index) ?? []), pin.text])])
        }
      }
    }
    // Attached figures: caption chunks, every paragraph that mentions the figure, and their neighbours.
    const figures = (input.figures ?? []).map((figure) => {
      const own = [...new Set(figure.mappingIds.flatMap((id) => mappingIndex.get(id) ?? []))].sort((a, b) => a - b)
      const captions = [...new Set(figure.captionMappingIds.flatMap((id) => mappingIndex.get(id) ?? []))].sort((a, b) => a - b)
      const caption = captions.length ? captions : own
      const key = figure.key ?? captionFigureKey(caption.map((i) => chunks[i]!.sourceText).join('\n'))?.key ?? null
      const ownSet = new Set([...own, ...caption])
      const mentions = key ? chunks.flatMap((chunk, i) => !ownSet.has(i) && mentionsFigure(chunk.sourceText, key) ? [i] : []) : []
      const nearby = new Set<number>()
      for (const i of [...caption, ...mentions.slice(0, FIGURE_MENTION_LIMIT)]) for (const n of [i - 1, i + 1]) if (n >= 0 && n < chunks.length && !ownSet.has(n)) nearby.add(n)
      for (const i of mentions) nearby.delete(i)
      return { figureId: figure.figureId, caption, mentions, nearby: [...nearby].sort((a, b) => a - b) }
    })
    const attached = new Set([...pinnedIndices, ...figures.flatMap((f) => [...f.caption, ...f.mentions.slice(0, FIGURE_MENTION_LIMIT)])])
    signal?.throwIfAborted()
    const totalChars = chunks.reduce((n, c) => n + c.sourceText.length, 0)
    const fullText = totalChars <= input.budgetChars
    const ranked = fullText ? [] : rankPaperChunks(chunks, input.question)
    const scoreByIndex = new Map(ranked.map((item, rank) => [item.index, { ...item, rank: rank + 1 }]))
    const outline = [...new Set(chunks.flatMap((c) => c.sectionPath))].slice(0, 128).map((s) => s.slice(0, 512))
    const pack: PaperContext = { documentId: input.documentId, contentRevisionId: revision.contentRevisionId, evidence: [], outline, truncated: !fullText }
    const chosen = new Map<number, PaperEvidence>()
    let bytes = ragWireByteLength(pack)
    let chars = outline.reduce((n, s) => n + s.length, 0)
    const add = (index: number, required = false): void => {
      if (chosen.has(index)) return
      const chunk = chunks[index]!
      const translatedSelections = translations.get(index) ?? []
      const length = chunk.sourceText.length + translatedSelections.reduce((n, s) => n + s.length, 0)
      const rank = scoreByIndex.get(index)
      const evidence: PaperEvidence = {
        evidenceId: `E${chosen.size + 1}`, chunkId: chunk.chunkId,
        locator: { documentId: input.documentId, artifactId: revision.artifactId, contentRevisionId: revision.contentRevisionId, contentHash: chunk.contentHash, mappingIds: [...chunk.mappingIds], pageStart: chunk.pageStart, pageEnd: chunk.pageEnd, sourceStartOffset: chunk.sourceStartOffset, sourceEndOffset: chunk.sourceEndOffset, offsetUnit: 'utf16' },
        sectionPath: [...chunk.sectionPath], text: chunk.sourceText, translatedSelections,
        mappingConfidence: translatedSelections.length ? 'translated' : 'source',
        scoreProvenance: [{ source: attached.has(index) ? 'selection' : fullText || !rank?.score ? 'full-text' : 'lexical', rank: rank?.rank ?? index + 1, score: attached.has(index) || fullText ? 1 : rank?.score ?? 0, ...(!fullText && !attached.has(index) && rank?.score ? { algorithm: 'bm25' as const } : {}) }]
      }
      const evidenceBytes = ragWireByteLength(evidence) + (chosen.size ? 1 : 0)
      if (chars + length > input.budgetChars || chosen.size >= 9_999 || bytes + evidenceBytes > PAPER_CHAT_MAX_BYTES) {
        pack.truncated = true
        if (required) throw new PaperContextError('RAG_LIMIT_EXCEEDED', '选区及相邻内容超过上下文预算，请减少选区')
        return
      }
      chosen.set(index, evidence)
      chars += length
      bytes += evidenceBytes
    }
    for (const index of pinnedIndices) add(index, true)
    for (const figure of figures) for (const index of figure.caption) add(index, true)
    for (const figure of figures) for (const index of figure.mentions.slice(0, FIGURE_MENTION_LIMIT)) add(index)
    for (const figure of figures) for (const index of figure.nearby) add(index)
    if (fullText) for (let i = 0; i < chunks.length; i++) add(i)
    else {
      // Give short-paper summaries priority even when the question is Chinese.
      const introductory = chunks.map((c, i) => ({ c, i })).filter(({ c }) => /abstract|introduction|摘要|引言/iu.test(c.sectionPath.join(' '))).slice(0, 4)
      for (const { i } of introductory) add(i)
      for (const { index, score } of ranked) if (score > 0) add(index)
      // No cross-language match: supply a bounded sample following the outline.
      for (let i = 0; i < chunks.length; i++) add(i)
    }
    const ordered = [...chosen.keys()].sort((a, b) => a - b)
    pack.evidence = ordered.map((index, i) => ({ ...chosen.get(index)!, evidenceId: `E${i + 1}` }))
    if (figures.length) {
      const ids = new Map(ordered.map((index, i) => [index, `E${i + 1}`]))
      const issued = (indices: readonly number[], max: number): string[] => indices.flatMap((i) => ids.has(i) ? [ids.get(i)!] : []).slice(0, max)
      pack.figures = figures.map((figure) => ({
        figureId: figure.figureId,
        sectionPath: [...(chunks[figure.caption[0] ?? -1]?.sectionPath ?? [])].slice(0, 16).map((s) => s.slice(0, 512)),
        captionEvidenceIds: issued(figure.caption, 32),
        mentionEvidenceIds: issued(figure.mentions, 64),
        nearbyEvidenceIds: issued(figure.nearby, 128),
        omittedMentions: figure.mentions.filter((i) => !ids.has(i)).length
      }))
    }
    pack.truncated ||= pack.evidence.length < chunks.length
    if (!pack.evidence.length) throw new PaperContextError('RAG_LIMIT_EXCEEDED', '论文段落超过上下文预算')
    signal?.throwIfAborted()
    return paperContextResultSchema.parse(pack)
  }
}
