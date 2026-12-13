import { z } from 'zod'
import { parseBriefResponse, type ParsedBrief } from './grounding'
import { byteLength } from './context'
import { archiveAnalysisSchema, paperBriefGenerationSchema } from './schema'
import { backgroundPoints } from './background'
import { type BriefMessage } from './prompt'

/** Only fully known draft shapes can be edited. Storage limits here are diagnostic,
 * never acceptance criteria. Re-check the combined object as a fresh answer. */
const draftSchema = paperBriefGenerationSchema.extend({ analysis: archiveAnalysisSchema })
const analysis = paperBriefGenerationSchema.shape.analysis
const abstractParts = z.tuple([analysis.shape.abstract, analysis.shape.abstract]).transform(parts => parts.join(''))
const backgroundParts = z.array(analysis.shape.background).length(3).transform(parts => parts.join('\n\n'))
const { contribution, progress, limitations } = analysis.shape.discussion.shape
const discussionParts = z.tuple([contribution, progress, limitations]).transform(([contribution, progress, limitations]) =>
  ({ contribution, progress, limitations }))
const patchSchema = z.object({
  tldr: paperBriefGenerationSchema.shape.tldr,
  abstract: z.union([analysis.shape.abstract, abstractParts]),
  background: z.union([analysis.shape.background, backgroundParts]),
  conclusions: analysis.shape.conclusions.length(3),
  discussion: z.union([analysis.shape.discussion, discussionParts]),
  conclusion1: analysis.shape.conclusions.element,
  conclusion2: analysis.shape.conclusions.element,
  conclusion3: analysis.shape.conclusions.element,
  ...analysis.shape.discussion.shape
}).partial().strict()

function json(raw: string): unknown {
  try { return JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) }
  catch { return undefined }
}

// Exactly one wire shape at a time. Preserve every unknown property for the
// strict schema to reject. No automatic completion of malformed JSON.
export function nestedBrief(raw: string): string {
  const value = json(raw)
  if (!value || typeof value !== 'object' || Array.isArray(value) || 'analysis' in value) return raw
  const { abstract, background, conclusions, discussion, ...rest } = value as Record<string, unknown>
  const parts = abstractParts.safeParse(abstract)
  const paragraphs = backgroundParts.safeParse(background)
  const points = discussionParts.safeParse(discussion)
  return JSON.stringify({ ...rest, analysis: {
    abstract: parts.success ? parts.data : abstract, background: paragraphs.success ? paragraphs.data : background, conclusions,
    discussion: points.success ? points.data : discussion
  } })
}

export interface BriefRevision {
  message: BriefMessage
  candidates(raw: string): string[]
}

// For a short but structurally correct point, ask for ONE supporting sentence.
// Regenerating its entire paragraph tends to return the same undersized text.
function sentenceRevision(original: z.infer<typeof draftSchema>, problems: readonly string[]): BriefRevision | undefined {
  const paragraphs = backgroundPoints(original.analysis.background)
  const edits = new Map<string, { text: string; target: number; apply(sentence: string): void }>()
  const draft = structuredClone(original)
  for (const problem of problems) {
    if (problem.includes('.total：')) continue
    const summary = /^analysis\.abstract：(\d+) 字/u.exec(problem)
    if (summary && Number(summary[1]) >= 120 && Number(summary[1]) < 170) {
      const text = original.analysis.abstract
      const target = Math.min(70, 210 - Number(summary[1]))
      edits.set('abstract', { text, target, apply: sentence => { draft.analysis.abstract = text + sentence } })
      continue
    }
    const match = /^analysis\.(background\.[012]|conclusions\.[012]\.text|discussion\.(?:contribution|progress|limitations))：(\d+) 字/u.exec(problem)
    if (!match || Number(match[2]) >= 100) return
    const target = 120 - Number(match[2])
    const [section, point] = match[1]!.split('.') as [string, string]
    const index = Number(point)
    if (section === 'background') {
      if (paragraphs.length !== 3 || paragraphs.some(p => !p.title)) return
      const paragraph = paragraphs[index]!
      const body = paragraph.text
      edits.set('background' + (index + 1), { text: paragraph.text, target, apply: sentence => {
        paragraph.text = body + sentence
        draft.analysis.background = paragraphs.map(p => p.title + '：' + p.text).join('\n\n')
      } })
    } else if (section === 'conclusions') {
      const conclusion = draft.analysis.conclusions[index]!
      edits.set('conclusion' + (index + 1), { text: conclusion.text, target, apply: sentence => { conclusion.text = original.analysis.conclusions[index]!.text + sentence } })
    } else {
      const key = point as keyof typeof draft.analysis.discussion
      const discussion = draft.analysis.discussion
      edits.set(point, { text: discussion[key], target, apply: sentence => { discussion[key] = original.analysis.discussion[key] + sentence } })
    }
  }
  if (!edits.size || [...edits.values()].some(e => !/[。！？]$/u.test(e.text) || e.target > 75)) return
  const example = Object.fromEntries(Array.from(edits, ([key, e]) => [key, '接续该段的完整论据，约' + e.target + '字']))
  const message: BriefMessage = { role: 'user', content: [
    '字段修订请求。段落篇幅不足。只返回可直接接在指定段落末尾的新句子。摘要若需补充，请用一句话给出结论适用的具体边界，不重复已有结论。background1、conclusion1 分别指第一条背景、第一条结论，依此类推。',
    '依据全文，用具体的条件、因果或对照解释上句，提供新的信息。结论的补充必须来自原 anchors。不要重复原文、标题和已有句意，不得补造数字、臆测或凑字数。每个字段用完整句号结束。若证据不足，请返回空字符串。',
    '用以下键名和结构输出 JSON，不添加说明或其他键。', JSON.stringify(example)
  ].join('\n') }
  return { message, candidates(answer) {
    const fields = z.record(z.string(), z.string().trim().min(1).max(180)).safeParse(json(answer))
    if (!fields.success || Object.keys(fields.data).length !== edits.size) return [nestedBrief(answer)]
    for (const [key, e] of edits) {
      const extra = fields.data[key]
      if (!extra || !extra.endsWith('。') || extra.includes('\n') || extra.includes(e.text) || e.text.includes(extra)) return [nestedBrief(answer)]
    }
    for (const [key, e] of edits) e.apply(fields.data[key]!)
    return [JSON.stringify(draft)]
  } }
}

/** No free-form paths, recursive merges, or changes to bibliographic evidence.
 * A provider may also elect to send a full replacement, checked by the caller. */
export function focusedRevision(raw: string, problems: readonly string[]): BriefRevision | undefined {
  if (byteLength(raw) > 16 * 1024) return
  const draft = draftSchema.safeParse(json(raw))
  if (!draft.success) return
  const original = draft.data
  if (original.analysis.conclusions.length !== 3) return
  const supplement = sentenceRevision(original, problems)
  if (supplement) return supplement
  const fields = new Map<string, unknown>()
  for (const problem of problems) {
    const path = problem.split('：', 1)[0]!
    if (path === 'tldr') fields.set('tldr', '一句话总结')
    else if (path === 'analysis.abstract') fields.set('abstract', ['问题、材料与方法，约115字', '接续前文的结果、对照和意义，约115字'])
    else if (path.startsWith('analysis.background')) fields.set('background', ['领域背景：120字', '已有方法：120字', '研究切入：120字'])
    else if (path.endsWith('.total')) continue // individual issues supply the specific fields
    else if (path.startsWith('analysis.discussion.')) {
      const key = path.split('.')[2]!
      if (!Object.hasOwn(analysis.shape.discussion.shape, key)) return
      fields.set(key, '三句完整短句，每句约35字')
    } else {
      const match = /^analysis\.conclusions\.([012])\.(?:text|anchors)$/u.exec(path)
      if (!match) return
      fields.set('conclusion' + (Number(match[1]) + 1), { title: '核心工作标题', text: '约120字的正文', anchors: ['E1'] })
    }
  }
  if (!fields.size) return
  const example = Object.fromEntries(fields)
  const instructions = [
    '字段修订请求。以下是校验问题，原始路径中的结论下标从0开始。修订用 conclusion1、conclusion2、conclusion3 对应第一、二、三条。',
    ...problems.slice(0, 12),
    '回到论文全文核实方法、条件、对照、数字和证据。只改有问题的字段和相互矛盾的内容。不要重复其他字段或照抄示例。每条结论都要给真实支持它的 anchors。每个背景段用短标题和全角冒号开头。',
    '若原文过长，务必用精确的文字解释长公式的机制和适用条件，正文无需重抄公式或推导，保留关键对照数字与证据。',
    '给出两种独立、完整、含义一致的修订。primary 压缩措辞，保留核心解释和必要条件，每点三句各约32字。alternative 详细阐明证据和推理，每点四句各约32字。若需修改摘要，用恰好两个连续的非空字符串保留关键发现。primary 每部分 95–105 个汉字；alternative 每部分 115–125 个汉字。摘要两部分合计不能超过 300 个原始字符，数字、英文字母、标点和空格均占一个字符。两版均须满足字数范围，短文不能省略已有的方法细节。不得截断原句、凭空补充或凑字数，确无证据写原文未说明。',
    '只返回如下结构的 JSON，保持键名，每种方案仅包含需修订的字段。\n' + JSON.stringify({ primary: example, alternative: example })
  ]
  function merge(value: unknown): string | undefined {
    const response = patchSchema.safeParse(value)
    if (!response.success) return
    const { tldr, abstract, background, conclusions, discussion, conclusion1, conclusion2, conclusion3, ...parts } = response.data
    // Some endpoints re-issue the affected section. Never choose between
    // conflicting versions of a field within the same candidate.
    if ((conclusions && (conclusion1 || conclusion2 || conclusion3)) || (discussion && Object.keys(parts).length)) return
    const before = original.analysis
    const points = [conclusion1, conclusion2, conclusion3]
    return JSON.stringify({
      ...original, tldr: tldr ?? original.tldr,
      analysis: {
        abstract: abstract ?? before.abstract, background: background ?? before.background,
        conclusions: conclusions ?? before.conclusions.map((point, index) => points[index] ?? point),
        discussion: discussion ?? { ...before.discussion, ...parts }
      }
    })
  }
  return {
    message: { role: 'user', content: instructions.join('\n') },
    candidates(answer) {
      const value = json(answer)
      const pair = z.object({ primary: z.unknown(), alternative: z.unknown() }).strict().safeParse(value)
      const result = (pair.success ? [pair.data.primary, pair.data.alternative] : [value])
        .map(merge).filter((text): text is string => !!text)
      return result.length ? result : [nestedBrief(answer)]
    }
  }
}

/** Never combine two different revisions. No field may bypass final schema,
 * length, count or evidence checks, including fields left unchanged. */
export function validatedDraft(candidates: readonly string[], ids: ReadonlySet<string>): ParsedBrief {
  let failure: ParsedBrief = { ok: false, problems: ['未收到符合格式的档案'] }
  for (const candidate of candidates) {
    const parsed = parseBriefResponse(candidate, { requireAnalysis: true, lengths: true })
    const draft = parsed.ok ? undefined : draftSchema.safeParse(json(candidate))
    const conclusions = parsed.ok ? parsed.content.analysis!.conclusions : draft?.success ? draft.data.analysis.conclusions : []
    const invalid = conclusions.flatMap((point, index) =>
      point.anchors.length && point.anchors.every(id => ids.has(id)) ? [] :
        ['analysis.conclusions.' + index + '.anchors：请引用实际支持本结论的原文分块编号'])
    if (!parsed.ok) { failure = { ok: false, problems: [...parsed.problems, ...invalid] }; continue }
    if (!invalid.length) return parsed
    failure = { ok: false, problems: invalid }
  }
  return failure
}
