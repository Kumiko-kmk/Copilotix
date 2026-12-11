import type { BriefPhase, BriefProgress } from '../contract/paperInsight'

/** Wall time is for the renderer clock. Durations use a monotonic clock. */
export class BriefTiming {
  private since = performance.now()
  private readonly start = this.since
  private readonly totals: Partial<Record<BriefPhase, number>> = {}
  readonly progress: BriefProgress = { phase: 'queued', startedAt: Date.now(), phaseStartedAt: Date.now(), attempt: 0, repair: false }

  enter(phase: BriefPhase) {
    const now = performance.now()
    const previous = this.progress.phase
    const elapsed = { phase: previous, attempt: this.progress.attempt, repair: this.progress.repair, phaseMs: Math.round(now - this.since) }
    this.totals[previous] = (this.totals[previous] ?? 0) + now - this.since
    this.since = now
    this.progress.phase = phase
    this.progress.phaseStartedAt = Date.now()
    return elapsed
  }

  snapshot() {
    const now = performance.now()
    const phase = this.progress.phase
    const elapsed = { ...this.totals, [phase]: (this.totals[phase] ?? 0) + now - this.since }
    return { durationMs: Math.round(now - this.start),
      phasesMs: Object.fromEntries(Object.entries(elapsed).map(([key, ms]) => [key, Math.round(ms)])) }
  }
}
