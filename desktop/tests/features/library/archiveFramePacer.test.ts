import { describe, expect, it } from 'vitest'
import { ArchiveFramePacer } from '../../../src/features/library/renderer/archive/archiveFramePacer'

describe('archive animation clock', () => {
  it.each([24, 30, 48, 60, 75, 90, 120, 144, 165, 240])('uses the available frames up to 60 per second at %i Hz', hz => {
    const pacer = new ArchiveFramePacer()
    const ticks = Array.from({ length: hz * 3 }, (_, i) => pacer.due(Math.round(i * 10000 / hz) / 10, i === 0))
    expect(ticks.filter(Boolean)).toHaveLength(3 * Math.min(hz, 60))
  })

  it('does not divide a slow display by a brief burst of faster callbacks', () => {
    const pacer = new ArchiveFramePacer()
    expect(pacer.due(0, true)).toBe(true)
    expect(pacer.due(4, false)).toBe(false)
    expect(pacer.due(8, false)).toBe(false)
    for (const now of [16.6, 50, 83.3, 116.6, 133.3, 150]) expect(pacer.due(now, false)).toBe(true)
  })

  it('wakes immediately and does not emit a burst after a stall', () => {
    const pacer = new ArchiveFramePacer()
    expect(pacer.due(100, true)).toBe(true)
    expect(pacer.due(105, true)).toBe(true)
    expect(pacer.due(116, false)).toBe(false)
    expect(pacer.due(1000, false)).toBe(true)
    expect(pacer.due(1001, false)).toBe(false)
    expect(pacer.due(1016.6, false)).toBe(true)
  })
})
