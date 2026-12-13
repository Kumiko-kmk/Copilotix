import { TARGET_FRAME_MS } from './archiveSceneConfig'

// Allow sub-millisecond rounding of requestAnimationFrame timestamps.
const EARLY_MS = 0.5

/** Pace by elapsed time. Never replay missed frames or assume a fixed refresh rate. */
export class ArchiveFramePacer {
  private next = 0

  due(now: number, waking: boolean): boolean {
    if (!waking && now + EARLY_MS < this.next) return false
    // Keep fractional time on 90/144 Hz displays. Once a whole frame
    // has been missed, start a fresh interval from the current vsync.
    if (waking || now + EARLY_MS >= this.next + TARGET_FRAME_MS) this.next = now
    this.next += TARGET_FRAME_MS
    return true
  }
}
