import { z } from 'zod'
import { parseBriefResponse, type ParsedBrief } from './grounding'
import { byteLength } from './context'
import { paperBriefDraftSchema as draftSchema, paperBriefGenerationSchema } from './schema'
import { backgroundPoints } from './background'
import { type BriefMessage } from './prompt'

/** Only fully known draft shapes can be edited. Storage limits here are diagnostic,
 * never acceptance criteria. Re-check the combined object as a fresh answer. */
const analysis = paperBriefGenerationSchema.shape.analysis
// Some JSON-only responses pad the two-part summary to the next field's
// three slots. Only a literal empty terminator is lossless. Join every part
// and enforce the exact same final character and display budgets.
const section = analysis.shape.abstract
const abstractParts = z.union([z.tuple([section, section]), z.tuple([section, section, z.literal('')])])
  .transform(parts => parts.join(''))
// A repair can budget one complete sentence for each scientific role.
// The five sentences are a single alternative. Never mix them with another draft.
const sentence = analysis.shape.abstract.refine(text => /[。！？]$/u.test(text) && !text.includes('\n'))
const abstractSentences = z.object({ question: sentence, method: sentence, setting: sentence, result: sentence, scope: sentence }).strict()
  .refine(value => new Set(Object.values(value)).size === 5)
  .transform(value => value.question + value.method + value.setting + value.result + value.scope)
const backgroundParts = z.array(analysis.shape.background).length(3).transform(parts => parts.join('\n\n'))
const { contribution, progress, limitations } = analysis.shape.discussion.shape
const discussionParts = z.tuple([contribution, progress, limitations]).transform(([contribution, progress, limitations]) =>
  ({ contribution, progress, limitations }))
const conclusion = analysis.shape.conclusions.element
// A length-only edit can preserve the original title and cited evidence verbatim.
const conclusionSentences = z.object({ work: sentence, mechanism: sentence, evidence: sentence }).strict()
  .refine(value => new Set(Object.values(value)).size === 3)
  .transform(value => value.work + value.mechanism + value.evidence)
const pointPatch = z.union([conclusion.shape.text, conclusion, conclusionSentences])
const discussionSentences = z.object({ claim: sentence, basis: sentence, implication: sentence }).strict()
  .refine(value => new Set(Object.values(value)).size === 3)
  .transform(value => value.claim + value.basis + value.implication)
const patchSchema = z.object({
  tldr: paperBriefGenerationSchema.shape.tldr,
  abstract: z.union([analysis.shape.abstract, abstractParts, abstractSentences]),
  background: z.union([analysis.shape.background, backgroundParts]),
  conclusions: analysis.shape.conclusions.length(3),
  discussion: z.union([analysis.shape.discussion, discussionParts]),
  conclusion1: pointPatch,
  conclusion2: pointPatch,
  conclusion3: pointPatch,
  contribution: z.union([contribution, discussionSentences]),
  progress: z.union([progress, discussionSentences]),
  limitations: z.union([limitations, discussionSentences])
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

// For a short but structurally correct point, ask for targeted supporting sentences.
// Regenerating its entire paragraph tends to return the same undersized text.
function sentenceRevision(original: z.infer<typeof draftSchema>, problems: readonly string[]): BriefRevision | undefined {
  const paragraphs = backgroundPoints(original.analysis.background)
  const edits = new Map<string, { text: string; target: number; apply(sentence: string): void }>()
  const draft = structuredClone(original)
  for (const problem of problems) {
    if (problem.includes('.total：')) continue
    const summary = /^analysis\.abstract：(\d+) 字/u.exec(problem)
    if (summary && Number(summary[1]) >= 110 && Number(summary[1]) < 170) {
      const text = original.analysis.abstract
      // Formulas and English names can consume the raw character budget well
      // before the display budget. A near miss only needs one supported point.
      if (Number(summary[1]) >= 145) {
        const target = 214 - Number(summary[1])
        if (text.length + target > 275) return
        edits.set('abstractEvidence', { text, target, apply: sentence => { draft.analysis.abstract = text + sentence } })
        continue
      }
      const target = Math.ceil((220 - Number(summary[1])) / 2)
      if (text.length + 2 * target > 285) return
      // Ask for two distinct, connected pieces of evidence. One short sentence
      // often cannot cover both the comparison and the conditions it depends on.
      edits.set('abstractEvidence', { text, target, apply: sentence => { draft.analysis.abstract = text + sentence } })
      edits.set('abstractScope', { text, target, apply: sentence => { draft.analysis.abstract += sentence } })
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
    '字段修订请求。只返回可直接接在指定段落末尾的新句子。键名中的数字指原文对应类别内从 1 开始的序号。仅补写下列 ' + edits.size + ' 项，切勿为其他段落添加内容。',
    ...(edits.has('abstractEvidence') ? [edits.has('abstractScope')
      ? '摘要补充两句。abstractEvidence 写支撑结果的关键证据或具体对照，abstractScope 紧接上句说明其成立条件和适用范围。避免重复摘要已有信息。'
      : '摘要只补充一句。abstractEvidence 交代一项能支撑结果的关键证据及其成立条件，不罗列多组数字或重抄公式。避免重复已有信息。'] : []),
    '依据全文，用具体的条件、因果或对照解释上句，提供新的信息。已有证据编号的段落只能使用该处证据。不要重复原文、标题和已有句意，不得补造数字、臆测或凑字数。每个字段用完整句号结束。若证据不足，请返回空字符串。',
    '用以下键名和结构输出 JSON，不添加说明或其他键。', JSON.stringify(example)
  ].join('\n') }
  return { message, candidates(answer) {
    const fields = z.record(z.string(), z.string().trim().min(1).max(180)).safeParse(json(answer))
    if (!fields.success || Object.keys(fields.data).length !== edits.size) return [nestedBrief(answer)]
    if (edits.has('abstractEvidence') && fields.data.abstractEvidence === fields.data.abstractScope) return [nestedBrief(answer)]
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
    else if (path === 'analysis.abstract') fields.set('abstract', '问题、方法、依据、结果、适用范围，连写五句约220字。')
    else if (path.startsWith('analysis.background')) fields.set('background', ['领域背景：120字', '已有方法：120字', '研究切入：120字'])
    else if (path.endsWith('.total')) continue // individual issues supply the specific fields
    else if (path.startsWith('analysis.discussion.')) {
      const key = path.split('.')[2]!
      if (!Object.hasOwn(analysis.shape.discussion.shape, key)) return
      fields.set(key, '三句完整短句，每句约35字')
    } else {
      const match = /^analysis\.conclusions\.([012])\.(?:text|anchors)$/u.exec(path)
      if (!match) return
      const name = 'conclusion' + (Number(match[1]) + 1)
      if (path.endsWith('.anchors')) fields.set(name, { title: '核心工作标题', text: '约120字的正文', anchors: ['E1'] })
      else if (!fields.has(name)) fields.set(name, '改写这一条结论的正文，约115字，不含标题')
    }
  }
  if (!fields.size) return
  // Present the briefest changes first so a long summary cannot eclipse them.
  const alternative = Object.fromEntries([...fields].sort(([a], [b]) => Number(a === 'abstract') - Number(b === 'abstract')))
  const primary: Record<string, unknown> = { ...alternative }
  for (const [name, value] of fields) {
    if (Object.hasOwn(analysis.shape.discussion.shape, name)) {
      primary[name] = { claim: '具体判断，约30字。', basis: '一项直接依据，约45字。', implication: '意义或适用范围，约35字。' }
    }
    if (!/^conclusion[123]$/u.test(name) || typeof value !== 'string') continue
    primary[name] = {
      work: '论文做了什么，约30字。', mechanism: '核心方法或机制，约35字。', evidence: '一项关键对照、条件与结果，约45字。'
    }
  }
  if (fields.has('abstract')) primary.abstract = {
    question: '研究问题与动机，约40字。', method: '核心方法或思路，约45字。', setting: '研究对象与验证依据，约45字。',
    result: '主要结果与对照，约55字。', scope: '意义及适用条件，约40字。'
  }
  // Avoid a third level of closing braces for a stand-alone summary repair.
  const summaryOnly = fields.size === 1 && fields.has('abstract')
  const example = summaryOnly ? { primary: primary.abstract, alternative: alternative.abstract } : { primary, alternative }
  const instructions = [
    '字段修订请求。以下是校验问题，原始路径中的结论下标从0开始。修订用 conclusion1、conclusion2、conclusion3 对应第一、二、三条。',
    ...problems.slice(0, 12),
    '回到论文全文核实方法、条件、对照、数字和证据。只改有问题的字段和相互矛盾的内容。不要重复其他字段或照抄示例。需要改写 anchors 时必须给出真实支持该结论的编号。每个背景段用短标题和全角冒号开头。',
    '若结论示例是字符串或 work、mechanism、evidence 三句话，只改写正文。三句话分别以句号结束，连读成段。保留原始标题和证据编号。正文须来自该条已列的原文分块。不另算差值、百分比或倍数。每个示例键都必须按示例类型返回，不能遗漏。',
    '如有讨论修订，claim、basis、implication 各写一句，以句号结束。若原文过长，用精确的文字解释长公式的机制和适用条件，无需重抄公式或推导。选最能说明本条结论的一组对照，保留其关键数字、条件和证据，避免罗列各组参数和所有实验结果。',
    '给出两种独立、完整、含义一致的修订。primary 压缩措辞，保留核心解释和必要条件，每点三句各约32字。alternative 详细阐明证据和推理，每点四句各约32字。两版均须满足字数范围，短文不能省略已有的方法细节。不得截断原句、凭空补充或凑字数，确无证据写原文未说明。',
    ...(fields.has('abstract') ? [
      '摘要的精简版 primary 只写五句完整的中文，按示例的五个字段输出，每句以句号结束，连读时自然成段。避免罗列多个实验指标，保留核心结果和条件。',
      '摘要的 alternative 用一个字符串写出完整段落，五句各约44字。两版摘要都要独立满足 200–300 字，原始总字符数必须在 300 以内，数字、英文字母、标点、空格也占字符。'
    ] : []),
    '只返回如下结构的 JSON，保持键名，每种方案仅包含需修订的字段。\n' + JSON.stringify(example)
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
        conclusions: conclusions ?? before.conclusions.map((point, index) => {
          const replacement = points[index]
          return typeof replacement === 'string' ? { ...point, text: replacement } : replacement ?? point
        }),
        discussion: discussion ?? { ...before.discussion, ...parts }
      }
    })
  }
  return {
    message: { role: 'user', content: instructions.join('\n') },
    candidates(answer) {
      const value = json(answer)
      const pair = z.object({ primary: z.unknown(), alternative: z.unknown() }).strict().safeParse(value)
      const patches = pair.success ? [pair.data.primary, pair.data.alternative] : [value]
      const result = patches.map(item => {
        if (summaryOnly && pair.success && (typeof item === 'string' ||
          (item && typeof item === 'object' && Object.hasOwn(item, 'question')))) return merge({ abstract: item })
        return merge(item)
      }).filter((text): text is string => !!text)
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
