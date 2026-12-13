import { describe, expect, it } from 'vitest'
import { briefContent, briefGeneration } from '../../fixtures/paperBrief'
import { buildFullBriefContext } from '@features/insight/core/paperBrief'
import { groundBrief } from '@features/insight/core/paperBrief/grounding'
import { focusedRevision, nestedBrief, validatedDraft } from '@features/insight/core/paperBrief/revision'

const ids = new Set(['E1'])
const { analysis, ...common } = briefGeneration
const wire = { ...common, ...analysis, abstract: [analysis.abstract.slice(0, 130), analysis.abstract.slice(130)], background: analysis.background.split('\n\n') }
function revise(draft: unknown) {
  const raw = JSON.stringify(draft)
  const result = validatedDraft([raw], ids)
  if (result.ok) throw new Error('Expected an invalid draft')
  const revision = focusedRevision(raw, result.problems)
  if (!revision) throw new Error('Expected a field revision')
  return (reply: unknown) => validatedDraft(revision.candidates(JSON.stringify(reply)), ids)
}

describe('full-text briefs on JSON-only providers', () => {
  it('uses all abstract parts verbatim and retains the native shape', () => {
    const parsed = validatedDraft([nestedBrief(JSON.stringify(wire))], ids)
    expect(parsed.ok && parsed.content.analysis).toEqual(analysis)
    expect(nestedBrief(JSON.stringify(briefGeneration))).toBe(JSON.stringify(briefGeneration))
  })

  it('keeps the three ordered discussion points on short papers, including length checks', () => {
    const { contribution, progress, limitations } = analysis.discussion
    const parse = (discussion: unknown) => validatedDraft([nestedBrief(JSON.stringify({ ...wire, discussion }))], ids)
    const parsed = parse([contribution, progress, limitations])
    expect(parsed.ok && parsed.content.analysis).toEqual(analysis)
    for (const malformed of [
      [contribution, progress], [contribution, '太短', limitations],
      [contribution, progress, limitations, 'extra'], { ...analysis.discussion, extra: 'ignored?' }
    ]) expect(parse(malformed).ok).toBe(false)
  })

  it('rejects extra keys, invalid shapes, duplicate titles, bad anchors and incomplete JSON', () => {
    for (const draft of [
      { ...wire, metadata_note: 'cannot hide this' },
      { ...wire, abstract: [...wire.abstract, 'hidden overflow'] },
      { ...wire, abstract: ['摘'.repeat(155), '要'.repeat(146)] },
      { ...wire, abstract: ['', analysis.abstract] },
      { ...wire, analysis },
      { ...wire, conclusions: [analysis.conclusions[0], analysis.conclusions[1], analysis.conclusions[0]] },
      { ...wire, conclusions: analysis.conclusions.map(point => ({ ...point, anchors: ['E1', 'E99'] })) }
    ]) expect(validatedDraft([nestedBrief(JSON.stringify(draft))], ids).ok).toBe(false)
    expect(validatedDraft([nestedBrief(JSON.stringify(wire).slice(0, -1))], ids).ok).toBe(false)
    expect(focusedRevision(JSON.stringify({ ...briefGeneration, unexpected: 1 }), ['analysis.abstract：不合规'])).toBeUndefined()
    expect(focusedRevision('x'.repeat(17 * 1024), [])).toBeUndefined()
  })

  it('requests the missing evidence and length fixes together, then validates each whole answer', () => {
    const draft = structuredClone(briefGeneration)
    draft.analysis.abstract = '摘'.repeat(326)
    draft.analysis.conclusions[0]!.anchors = ['E9']
    const fix = revise(draft)
    const complete = { abstract: wire.abstract, conclusion1: analysis.conclusions[0] }
    expect(fix({ primary: { abstract: wire.abstract }, alternative: { conclusion1: analysis.conclusions[0] } }).ok).toBe(false)
    expect(fix({ primary: { ...complete, metadata: {} }, alternative: { abstract: '短' } }).ok).toBe(false)
    const verified = fix({ primary: { abstract: '短' }, alternative: complete })
    expect(verified.ok && verified.content.analysis).toEqual(analysis)
    expect(fix(briefGeneration).ok).toBe(true)
    expect(fix({ ...complete, conclusions: analysis.conclusions }).ok).toBe(false)
    expect(fix({ abstract: wire.abstract, conclusions: analysis.conclusions }).ok).toBe(true)
  })

  it('accepts complete supporting sentences only for the requested paragraphs', () => {
    const draft = structuredClone(briefGeneration)
    const short = '理'.repeat(76) + '。'
    draft.analysis.background = draft.analysis.background.replace(/已有方法：[^\n]+/u, '已有方法：' + short)
    draft.analysis.conclusions[2]!.text = short
    draft.analysis.discussion.progress = short
    const fix = revise(draft)
    const extra = '证'.repeat(40) + '。'
    const patch = { background2: extra, conclusion3: extra, progress: extra }
    for (const invalid of [{}, { ...patch, background2: '短。' }, { ...patch, progress: short },
      { ...patch, metadata: {} }, { ...patch, conclusion3: '句'.repeat(50) }]) {
      expect(fix(invalid).ok).toBe(false)
    }
    const parsed = fix(patch)
    expect(parsed.ok && parsed.content.analysis?.conclusions[2]?.text).toBe(short + extra)
    expect(parsed.ok && parsed.content.analysis?.background).toContain('已有方法：' + short + extra + '\n\n')
    expect(parsed.ok && parsed.content.analysis?.discussion).toEqual({ ...analysis.discussion, progress: short + extra })
    expect(fix(patch)).toEqual(parsed)
  })

  it('recognizes spaced VLM scalar assignments without gluing adjacent table cells, prose or vectors', () => {
    const content = structuredClone(briefContent)
    content.findings[0]!.evidence = '使用 4000 步预热。'
    const verified = (text: string) => groundBrief(content, buildFullBriefContext('Learning rate schedule\n\n' + text, '')).checks[0]?.numbersVerified
    for (const text of ['$. s t e p s = 4 0 0 0$', '$$n = 4 0 0 0$$', 'steps = 4,000']) expect(verified(text)).toBe(true)
    for (const text of ['steps = 4 0 0 0', '$4 0 0 0$', '$v=[4 0 0 0]$', '$n=4 0 0 0.7$', '4 | 0 | 0 | 0', '$n=40001$']) {
      expect(verified(text)).toBe(false)
    }
  })
})
