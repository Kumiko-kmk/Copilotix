import type { ProviderKey } from '@platform/models/contract/models'
import { BriefTiming } from './briefTiming'
import { classifyModelFailure, ModelConnectionUnavailable } from '@platform/models/runtime/modelRuntime'
import { z } from 'zod'
import { lstat, open } from 'node:fs/promises'
import { createHash } from 'node:crypto'

import { buildFullBriefContext, PaperBriefInputError } from '../core/paperBrief/context'
import { briefSourceSchema, briefContextResultSchema, type BriefSource } from '../core/paperBrief/contracts'
import { focusedRevision, nestedBrief, validatedDraft, type BriefRevision } from '../core/paperBrief/revision'
import { paperBriefModelOutputSchema } from '../core/paperBrief/schema'
import type { ModelGateway } from '@platform/models/main/modelGateway'
import { assembleBrief, buildBriefMessages, buildBriefRepairMessage, clipPreviousAnswer, PAPER_BRIEF_REQUEST, PAPER_BRIEF_MAX_REQUEST_BYTES, type PaperBrief } from '../core/paperBrief'
import type { BriefContextResult, BriefAnchor } from '../core/paperBrief/contracts'
import { paperInsightStateSchema, paperInsightRequestSchema, type PaperInsightState, type BriefPhase } from '../contract/paperInsight'
import { resolvePaperChatModel, type PaperChatProvider } from '@features/chat/contract/paperChatSchemas'
import type { ModelPlan } from '@features/settings/contract/modelRouting'
import type { Job } from '@platform/jobs/core/jobs'
import { ChatProviderError, abortable } from '@platform/models/main/cloudProvider'
import type { ProviderTokenUsage } from '@features/settings/main'
import { CodexGenerationError, codexFailure } from '@platform/codex/runtime/codexRuntime'
import { archiveInsightListRequestSchema, type ArchiveInsightSnapshot } from '../contract/archiveInsight'

export async function loadFullBriefContext(documentId: string, signal: AbortSignal,
  source: () => Promise<BriefSource>): Promise<BriefContextResult> {
  signal.throwIfAborted()
  const descriptor = briefSourceSchema.parse(await source())
  if (descriptor.documentId !== documentId) throw new PaperBriefInputError('论文来源不匹配')
  for (const artifact of descriptor.sources) {
    signal.throwIfAborted()
    const info = await lstat(artifact.path)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 16 * 1024 * 1024) throw new PaperBriefInputError('论文全文来源无效或超过 16 MiB；未截断内容')
    const handle = await open(artifact.path, 'r')
    let data: Buffer
    try {
      if ((await handle.stat()).size > 16 * 1024 * 1024) throw new PaperBriefInputError('论文全文超过 16 MiB；未截断内容')
      data = await handle.readFile({ signal })
    } finally { await handle.close() }
    if (createHash('sha256').update(data).digest('hex') !== artifact.hash) throw new PaperBriefInputError('论文内容正在更新，请重试')
    const markdown = data.toString('utf8')
    if (!markdown.trim()) continue
    signal.throwIfAborted()
    const after = briefSourceSchema.parse(await source())
    if (after.documentId !== documentId || after.sourceRevision !== descriptor.sourceRevision || JSON.stringify(after.sources) !== JSON.stringify(descriptor.sources)) throw new PaperBriefInputError('论文内容正在更新，请重试')
    return briefContextResultSchema.parse({ documentId, sourceRevision: descriptor.sourceRevision,
      context: buildFullBriefContext(artifact.language === 'original' ? markdown : '', artifact.language === 'translated' ? markdown : '') })
  }
  throw new PaperBriefInputError('论文正文为空')
}

export interface PaperInsightDependencies {
  plan(): Promise<ModelPlan>
  keys(provider: PaperChatProvider): Promise<readonly ProviderKey[]>
  get(documentId: string): Promise<PaperInsightState>
  listSaved?(documentIds: readonly string[]): Promise<ArchiveInsightSnapshot[]>
  context(documentId: string, signal: AbortSignal): Promise<BriefContextResult>
  save(documentId: string, brief: PaperBrief, anchors: BriefAnchor[]): Promise<unknown>
  stream: ModelGateway['stream']
  recordUsage(provider: PaperChatProvider, usage: ProviderTokenUsage): Promise<void>
  changed(documentId: string, state: PaperInsightState): void
  canStart(): boolean
  /** Local descriptor check for startup recovery; never reads/uploads paper text. */
  hasText?(documentId: string): Promise<boolean>
  /** Receives only classified, log-safe failure details; never prompts, paper text or keys. */
  log?(details: Record<string, unknown>): void
}
type Run = { timing: BriefTiming; documentId: string; automatic: boolean; controller: AbortController; done: Promise<void>; finish(): void }

const PAPER_INSIGHT_CONCURRENCY = 8

/** One queued/running generation per document; bounded network work only. */
export class PaperInsightService {
  private readonly runs = new Map<string, Run>()
  private readonly queue: Run[] = []
  private readonly failures = new Map<string, PaperInsightState>()
  private readonly blocked = new Set<string>()
  private active = 0
  private paused = false
  private destroyed = false
  private recovery?: { controller: AbortController; done: Promise<void> }
  constructor(private readonly deps: PaperInsightDependencies) {}

  private emit(documentId: string, state: PaperInsightState): void {
    const valid = paperInsightStateSchema.parse(state)
    if (valid.status === 'failed') {
      this.failures.set(documentId, valid)
      if (this.failures.size > 256) this.failures.delete(this.failures.keys().next().value!)
    } else this.failures.delete(documentId)
    try { this.deps.changed(documentId, valid) } catch { /* A closed renderer must not interrupt durable generation. */ }
  }

  private async authorization(selected?: PaperChatProvider, excluded = new Set<PaperChatProvider>()) {
    const { settings, order } = await this.deps.plan()
    for (const provider of order) {
      if (excluded.has(provider) || selected && selected !== provider) continue
      const keys = provider === 'codex' ? [] : await this.deps.keys(provider)
      if (provider !== 'codex' && !keys.length) continue
      const model = resolvePaperChatModel(provider, provider === 'codex' ? settings.codex?.chatModel : provider === 'qwen' ? settings.qwenChatModel : settings.deepseekChatModel)
      return { settings, provider, keys, model } as const
    }
    return { reason: '当前没有可用模型。请在服务连接中启用服务商并验证密钥，或检查连接冷却状态。' } as const
  }

  private phase(run: Run, phase: BriefPhase, attempt = run.timing.progress.attempt, repair = run.timing.progress.repair): void {
    const elapsed = run.timing.enter(phase)
    this.deps.log?.({ documentId: run.documentId, status: 'phase', ...elapsed })
    Object.assign(run.timing.progress, { attempt, repair })
    this.emit(run.documentId, { status: 'generating', progress: { ...run.timing.progress } })
  }

  list(documentIds: readonly string[]): Promise<ArchiveInsightSnapshot[]> {
    const request = archiveInsightListRequestSchema.parse({ documentIds })
    return this.deps.listSaved?.(request.documentIds) ?? Promise.resolve([])
  }

  async getSaved(documentId: string): Promise<PaperInsightState> {
    paperInsightRequestSchema.parse({ documentId })
    try { return paperInsightStateSchema.parse(await this.deps.get(documentId)) }
    catch { return { status: 'failed', error: '无法读取本地解读，请检查论文目录后重试。' } }
  }

  async get(documentId: string): Promise<PaperInsightState> {
    paperInsightRequestSchema.parse({ documentId })
    const run = this.runs.get(documentId)
    if (run) return { status: 'generating', progress: { ...run.timing.progress } }
    try {
      const stored = await this.deps.get(documentId)
      if (stored.status === 'ready') return stored
      const auth = await this.authorization()
      if (auth.reason !== undefined) return { status: 'unavailable', reason: auth.reason }
      return this.failures.get(documentId) ?? stored
    } catch { return { status: 'failed', error: '无法读取本地解读，请检查论文目录后重试。' } }
  }

  async generate(documentId: string, automatic = false): Promise<void> {
    paperInsightRequestSchema.parse({ documentId })
    if (this.runs.has(documentId)) return
    if (this.destroyed || this.paused || this.blocked.has(documentId) || !this.deps.canStart()) throw new Error('文库正在维护或退出，请稍后再试。')
    if (this.runs.size >= 200) throw new Error('待生成解读过多，请稍后重试。')
    let finish!: () => void
    const run: Run = { timing: new BriefTiming(), documentId, automatic, controller: new AbortController(), done: new Promise<void>((resolve) => { finish = resolve }), finish: () => finish() }
    this.runs.set(documentId, run)
    this.queue.push(run)
    this.emit(documentId, { status: 'generating', progress: { ...run.timing.progress } })
    this.pump()
  }

  /** Resume only missing cards after a restart; ready/stale cards remain untouched. */
  recover(documentIds: readonly string[]): Promise<void> {
    if (this.recovery) return this.recovery.done
    const controller = new AbortController(), signal = controller.signal
    const recovery = { controller, done: Promise.resolve() }
    recovery.done = (async () => {
      const hasText = this.deps.hasText
      if (!hasText) return
      for (const documentId of new Set(documentIds)) {
        if (signal.aborted || this.destroyed || this.paused || !this.deps.canStart()) return
        if (this.runs.has(documentId)) continue
        const stored = await abortable(this.deps.get(documentId), signal).catch(() => null)
        if (stored?.status !== 'missing' || !await abortable(hasText(documentId), signal).catch(() => false)) continue
        // Keep only IDs pending locally; full contexts are loaded by active runs.
        while (this.runs.size >= 200) {
          await abortable(Promise.race([...this.runs.values()].map(run => run.done)), signal)
        }
        if (signal.aborted || this.destroyed || this.paused || !this.deps.canStart()) return
        if (this.blocked.has(documentId)) continue
        await this.generate(documentId, true)
      }
    })().finally(() => { if (this.recovery === recovery) this.recovery = undefined })
    this.recovery = recovery
    return recovery.done
  }

  private pump(): void {
    while (!this.paused && !this.destroyed && this.active < PAPER_INSIGHT_CONCURRENCY && this.queue.length) {
      const run = this.queue.shift()!
      this.active++
      void this.execute(run).finally(() => {
        this.runs.delete(run.documentId)
        this.active--
        run.finish()
        this.pump()
      })
    }
  }

  private async execute(run: Run): Promise<void> {
    const { documentId, controller } = run
    const signal = controller.signal
    // The detailed brief streams up to ~6000 output tokens; allow for slow provider periods.
    const timer = setTimeout(() => controller.abort(new Error('timeout')), 600_000)
    const tried = new Set<PaperChatProvider>()
    let stage = 'prepare', provider: PaperChatProvider | undefined, attempts = 0
    const report = (status: string) => this.deps.log?.({ documentId, status, provider, attempts, ...run.timing.snapshot() })
    let problems: string[] | undefined
    try {
      signal.throwIfAborted()
      this.phase(run, 'stored')
      const stored = await this.deps.get(documentId)
      signal.throwIfAborted()
      if (run.automatic && stored.status === 'ready' && !stored.stale) { report('already-ready'); this.emit(documentId, stored); return }
      this.phase(run, 'routing')
      let auth = await this.authorization()
      signal.throwIfAborted()
      if (auth.reason !== undefined) { report('unavailable'); this.emit(documentId, { status: 'unavailable', reason: auth.reason }); return }
      stage = 'context'
      this.phase(run, 'context')
      const context = await this.deps.context(documentId, signal)
      if (context.documentId !== documentId) throw new Error('scope mismatch')
      let messages: ReturnType<typeof buildBriefMessages> = []
      let selected: PaperChatProvider | undefined
      let revision: BriefRevision | undefined
      // The fallback provider starts from a clean prompt with its own repair attempt.
      const switchTo = (next: PaperChatProvider, category: string): void => {
        this.deps.log?.({ documentId, status: 'fallback', from: provider, to: next, category, ...(problems ? { problems } : {}) })
        selected = next
        revision = undefined
        messages.splice(2)
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        // Recheck credentials and configuration after queue/context work and before retries.
        this.phase(run, 'routing')
        auth = await this.authorization(selected, tried)
        signal.throwIfAborted()
        if (auth.reason !== undefined) { report('unavailable'); this.emit(documentId, { status: 'unavailable', reason: auth.reason }); return }
        stage = 'generate'; provider = auth.provider; attempts++
        selected = provider
        if (!attempt) messages = buildBriefMessages(context.context, auth.provider !== 'codex')
        this.phase(run, 'modelQueue', attempts, attempt > 0)
        let answer = ''
        let usage: Awaited<ReturnType<PaperInsightDependencies['stream']>>
        try {
          usage = await this.deps.stream({
            provider: auth.provider, model: auth.model, keys: auth.keys,
            baseUrl: auth.provider === 'qwen' ? auth.settings.qwenBaseUrl : auth.settings.deepseekBaseUrl,
            signal, messages, purpose: 'brief', lane: 'background', firstByteMs: 120_000, ...(auth.provider === 'codex' ? { effort: 'medium' as const, outputSchema: z.toJSONSchema(paperBriefModelOutputSchema) } : {}), ...PAPER_BRIEF_REQUEST, maxRequestBytes: PAPER_BRIEF_MAX_REQUEST_BYTES,
            onDispatch: () => this.phase(run, 'firstText'),
            onDelta: (delta) => {
              signal.throwIfAborted()
              if (!answer && delta) this.phase(run, 'writing')
              if (answer.length + delta.length > 32_768) throw new Error('output budget exceeded')
              answer += delta
            }
          })
        } catch (error) {
          // Change recipient only before any output, for a failed connection or credential.
          tried.add(auth.provider)
          const recoverable = error instanceof ModelConnectionUnavailable ||
            (error instanceof CodexGenerationError ? error.code !== 'RAG_LIMIT_EXCEEDED' :
              ['credentials', 'transient'].includes(classifyModelFailure(error)) || codexFailure(error).retryable)
          const next = !answer && !signal.aborted && recoverable ? (await this.authorization(undefined, tried)).provider : undefined
          if (!next) throw error
          switchTo(next, failureCategory(error)); attempt = -1
          continue
        }
        if (usage) await this.deps.recordUsage(auth.provider, usage).catch(() => undefined)
        signal.throwIfAborted()
        stage = 'parse'
        this.phase(run, 'checking')
        this.deps.log?.({ documentId, status: 'model-response', provider, model: auth.model, attempt: attempts,
          repair: attempt > 0, outputChars: answer.length, ...run.timing.snapshot() })
        const candidate = auth.provider === 'codex' ? answer : nestedBrief(answer)
        const parsed = validatedDraft(revision?.candidates(answer) ?? [candidate], new Set(context.context.excerpts.map(excerpt => excerpt.id)))
        if (!parsed.ok) {
          problems = problemFields(parsed.problems)
          if (attempt === 0) {
            revision = auth.provider === 'codex' ? undefined : focusedRevision(candidate, parsed.problems)
            messages.push({ role: 'assistant', content: revision ? answer : clipPreviousAnswer(answer) },
              revision?.message ?? buildBriefRepairMessage(parsed.problems, auth.provider !== 'codex'))
            continue
          }
          // The strict length contract can defeat one model; another enabled provider gets a full try.
          tried.add(auth.provider)
          const next = auth.provider === 'codex' && !signal.aborted ? (await this.authorization(undefined, tried)).provider : undefined
          if (!next) throw new Error('invalid structured response')
          switchTo(next, 'invalid-structured-response'); attempt = -1
          continue
        }
        const brief = assembleBrief(parsed.content, context.context, {
          provider: auth.provider, model: auth.model, sourceRevision: context.sourceRevision
        })
        const cited = new Set([...brief.findings.flatMap((finding) => finding.anchors),
          ...Object.values(brief.metadata ?? {}).flatMap(fact => fact?.anchors ?? [])])
        const anchors = context.context.excerpts.filter((excerpt) => cited.has(excerpt.id)).map(({ id, section, text }) => ({ id, section, text }))
        signal.throwIfAborted()
        // Await atomic write even when cancellation arrives during commit, then report actual disk state.
        stage = 'save'
        this.phase(run, 'saving')
        await this.deps.save(documentId, brief, anchors)
        this.emit(documentId, await this.deps.get(documentId))
        report('completed')
        return
      }
    } catch (error) {
      const reason: unknown = signal.reason
      this.deps.log?.({ documentId, status: signal.aborted ? 'cancelled' : 'failed', stage, provider, attempts, ...run.timing.snapshot(),
        category: signal.aborted ? (reason instanceof Error && reason.message === 'timeout' ? 'timeout' : 'cancelled') : failureCategory(error),
        ...(stage === 'parse' && problems ? { problems } : {}) })
      if (signal.aborted) {
        const stored = await this.deps.get(documentId).catch((): PaperInsightState => ({ status: 'missing' }))
        this.emit(documentId, stored.status === 'ready' ? stored : { status: 'failed', error: '生成已取消或超时，可重新生成。' })
      } else {
        // Never persist or forward provider bodies, prompts, paths or API keys in errors.
        this.emit(documentId, { status: 'failed', error: error instanceof PaperBriefInputError ? error.message
          : error instanceof Error && 'code' in error && error.code === 'RAG_LIMIT_EXCEEDED'
            ? '论文全文超过所选模型或请求容量；未截断内容，请选择更大上下文的模型。'
            : error instanceof Error && 'code' in error && error.code === 'EMBEDDING_RATE_LIMITED'
              ? '服务商限流，请稍后重试。'
              // Codex messages are fixed application text, never provider bodies.
              : error instanceof CodexGenerationError ? error.message : '生成或保存 AI 解读失败，请检查模型服务与论文内容后重试。' })
      }
    } finally { clearTimeout(timer) }
  }

  cancel(documentId: string): { cancelled: boolean } {
    const run = this.runs.get(documentId)
    if (!run) return { cancelled: false }
    run.controller.abort()
    const queued = this.queue.indexOf(run)
    if (queued >= 0) {
      this.deps.log?.({ documentId, status: 'cancelled', stage: 'queued', ...run.timing.snapshot() })
      this.queue.splice(queued, 1)
      this.runs.delete(documentId)
      this.emit(documentId, { status: 'failed', error: '生成已取消，可重新生成。' })
      run.finish()
    }
    return { cancelled: true }
  }
  cancelAll(): void {
    this.recovery?.controller.abort()
    for (const run of [...this.runs.values()]) this.cancel(run.documentId)
  }
  async cancelAndSettle(): Promise<void> {
    const recovery = this.recovery
    this.cancelAll()
    await Promise.all([...this.runs.values()].map((run) => run.done).concat(recovery ? [recovery.done.catch(() => undefined)] : []))
  }
  async pause(): Promise<void> { this.paused = true; await this.cancelAndSettle() }
  resume(): void { if (!this.destroyed) { this.paused = false; this.pump() } }
  async dispose(): Promise<void> { this.destroyed = true; await this.pause() }
  async deleteDocument<T>(documentId: string, remove: () => Promise<T>): Promise<T> {
    if (this.blocked.has(documentId)) throw new Error('论文正在删除')
    this.blocked.add(documentId)
    try {
      const run = this.runs.get(documentId)
      this.cancel(documentId)
      await run?.done
      return await remove()
    } finally { this.blocked.delete(documentId); this.failures.delete(documentId) }
  }
  async onJobChanged(job: Pick<Job, 'kind' | 'status' | 'documentId'>): Promise<void> {
    if (!['translate', 'parse'].includes(job.kind) || job.status !== 'succeeded' || !this.deps.canStart() || this.paused || this.destroyed) return
    // Full original text is ready after parsing: analysis overlaps translation.
    // The translation event also recovers older imports and failed generation.
    await this.generate(job.documentId, true)
  }
}

/** Field paths and display lengths from parser hints (e.g. "analysis.abstract:178"); never generated text. */
function problemFields(problems: readonly string[]): string[] {
  return problems.slice(0, 12).map((problem) => {
    const [path = '', detail = ''] = problem.split('：', 2)
    const field = /^[\w.]{1,80}$/u.test(path) ? path : 'other'
    const length = /^(\d+) (?:字|项)/u.exec(detail)?.[1]
    return length ? `${field}:${length}` : field
  })
}

/** Log-safe failure label: error classes and fixed internal messages only. */
function failureCategory(error: unknown): string {
  if (error instanceof CodexGenerationError) return `codex:${error.category}`
  if (error instanceof ChatProviderError) return `provider:${error.code}`
  if (error instanceof PaperBriefInputError) return 'input'
  const message = error instanceof Error ? error.message : ''
  if (message === 'invalid structured response') return 'invalid-structured-response'
  if (message === 'output budget exceeded') return 'output-budget'
  if (message === 'scope mismatch') return 'scope-mismatch'
  return codexFailure(error).category
}
