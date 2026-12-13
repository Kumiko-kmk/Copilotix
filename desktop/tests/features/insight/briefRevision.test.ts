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

  it('joins a literal empty terminator losslessly, but never ignores other fields or budgets', () => {
    const parse = (abstract: unknown) => validatedDraft([nestedBrief(JSON.stringify({ ...wire, abstract }))], ids)
    const ok = parse([...wire.abstract, ''])
    expect(ok.ok && ok.content.analysis?.abstract).toBe(analysis.abstract)
    for (const bad of [['短', '短', ''], ['字'.repeat(201), '字'.repeat(103), ''], [...wire.abstract, ' '],
      [...wire.abstract, null], [...wire.abstract, '', ''], [wire.abstract[0], '', wire.abstract[1]]]) {
      expect(parse(bad).ok).toBe(false)
    }
  })

  it('reports an undersized abstract alongside structural defects during a full rewrite', () => {
    const raw = nestedBrief(JSON.stringify({ ...wire, abstract: ['一'.repeat(90), '二'.repeat(70)], discussion: ['a', 'b', 'c', 'd'] }))
    const failure = validatedDraft([raw], ids)
    expect(!failure.ok && failure.problems).toEqual(expect.arrayContaining([
      expect.stringMatching(/^analysis\.abstract：160 字/u), expect.stringMatching(/^analysis\.discussion：/u)
    ]))
    expect(focusedRevision(raw, ['analysis.discussion：格式错误'])).toBeUndefined()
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

  it('reports secondary problems even when a raw abstract exceeds the generation budget', () => {
    const draft = structuredClone(briefGeneration)
    draft.analysis.abstract = 'A'.repeat(301)
    draft.analysis.discussion.progress = '短'
    draft.analysis.conclusions[2]!.anchors = ['E404']
    const checked = validatedDraft([JSON.stringify(draft)], ids)
    if (checked.ok) throw new Error('Invalid draft accepted')
    for (const field of ['analysis.abstract', 'analysis.discussion.progress', 'analysis.conclusions.2.anchors']) {
      expect(checked.problems.some(issue => issue.startsWith(field + '：'))).toBe(true)
    }
  })

  it('keeps titles and anchors when revising the text of an overlong conclusion with the abstract', () => {
    const draft = structuredClone(briefGeneration)
    draft.analysis.abstract = '摘'.repeat(330)
    draft.analysis.conclusions[2]!.text = '证'.repeat(170)
    const fix = revise(draft)
    const patch = { conclusion3: analysis.conclusions[2]!.text, abstract: wire.abstract }
    expect(fix({ abstract: patch.abstract }).ok).toBe(false)
    const ok = fix(patch)
    expect(ok.ok && ok.content.analysis).toEqual(analysis)
    draft.analysis.conclusions[2]!.anchors = ['E99']
    expect(revise(draft)(patch).ok).toBe(false)
  })

  it('preserves a complete three-sentence revision and the original evidence, without mixing drafts', () => {
    const draft = structuredClone(briefGeneration)
    draft.analysis.conclusions[1]!.text = '证'.repeat(180)
    draft.analysis.discussion.progress = '文'.repeat(190)
    const fix = revise(draft)
    const conclusion2 = { work: '工'.repeat(36) + '。', mechanism: '机'.repeat(36) + '。', evidence: '据'.repeat(41) + '。' }
    const progress = { claim: '判'.repeat(38) + '。', basis: '依'.repeat(43) + '。', implication: '界'.repeat(34) + '。' }
    const ok = fix({ primary: { conclusion2, progress }, alternative: {} })
    expect(ok.ok && ok.content.analysis?.conclusions[1]).toEqual({ ...analysis.conclusions[1], text: Object.values(conclusion2).join('') })
    expect(ok.ok && ok.content.analysis?.discussion.progress).toBe(Object.values(progress).join(''))
    expect(fix({ primary: { conclusion2 }, alternative: { progress } }).ok).toBe(false)
    expect(fix({ conclusion2: { ...conclusion2, evidence: '' }, progress }).ok).toBe(false)
    expect(fix({ conclusion2, progress: { ...progress, basis: progress.claim } }).ok).toBe(false)
    expect(fix({ conclusion2, progress: { ...progress, title: '额外字段' } }).ok).toBe(false)
  })

  it('uses all five sentences of one complete abstract or rejects it', () => {
    const draft = structuredClone(briefGeneration)
    draft.analysis.abstract = '摘'.repeat(320)
    const fix = revise(draft)
    const abstract = { question: '题'.repeat(45) + '。', method: '方'.repeat(46) + '。', setting: '据'.repeat(45) + '。',
      result: '果'.repeat(63) + '。', scope: '界'.repeat(47) + '。' }
    const ok = fix({ primary: { abstract }, alternative: { abstract: '摘'.repeat(310) } })
    expect(ok.ok && ok.content.analysis?.abstract).toBe(Object.values(abstract).join(''))
    expect(fix({ primary: abstract, alternative: '短' })).toEqual(ok)
    expect(fix({ primary: { ...abstract, other: true }, alternative: '短' }).ok).toBe(false)
    expect(fix({ primary: abstract, alternative: '短', unexpected: true }).ok).toBe(false)
    const second = fix({ primary: { ...abstract, scope: '' }, alternative: analysis.abstract })
    expect(second.ok && second.content.analysis).toEqual(analysis)
    for (const patch of [{ setting: undefined }, { result: '' }, { scope: '未结束' }, { scope: abstract.method }, { unknown: '不应通过' },
      { result: '果'.repeat(235) + '。' }]) {
      expect(fix({ abstract: { ...abstract, ...patch } }).ok).toBe(false)
    }
  })

  it('uses one evidence sentence near the display threshold without exceeding raw storage', () => {
    const draft = structuredClone(briefGeneration)
    draft.analysis.abstract = '据'.repeat(125) + 'model'.repeat(14) + '。'
    const fix = revise(draft)
    const abstractEvidence = '补'.repeat(52) + '。'
    const ok = fix({ abstractEvidence })
    expect(ok.ok && ok.content.analysis?.abstract).toBe(draft.analysis.abstract + abstractEvidence)
    expect(fix({ abstractEvidence: '长'.repeat(110) + '。' }).ok).toBe(false)
    expect(fix({ abstractEvidence, abstractScope: '多余的条件。' }).ok).toBe(false)
  })

  it('requires distinct evidence and scope when a short supporting sentence would be insufficient', () => {
    const draft = structuredClone(briefGeneration)
    draft.analysis.abstract = '简'.repeat(119) + '。'
    draft.analysis.background = draft.analysis.background.replace(/已有方法：[^\n]+/u, '已有方法：' + '理'.repeat(71) + '。')
    const fix = revise(draft)
    expect(fix({ abstract: '界'.repeat(46) + '。', background2: '证'.repeat(45) + '。' }).ok).toBe(false)
    const patch = { abstractEvidence: '证'.repeat(46) + '。', abstractScope: '界'.repeat(46) + '。', background2: '据'.repeat(45) + '。' }
    expect(fix({ ...patch, abstractScope: patch.abstractEvidence }).ok).toBe(false)
    const ok = fix(patch)
    expect(ok.ok && ok.content.analysis?.abstract).toBe(draft.analysis.abstract + patch.abstractEvidence + patch.abstractScope)
    expect(fix(patch)).toEqual(ok)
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
