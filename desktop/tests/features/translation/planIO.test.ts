import { describe, expect, it } from 'vitest'
import { prepareUnits } from '@features/translation/utility/planIO'

describe('parallel translation plan preparation', () => {
  it('keeps stable indices and bounds independent writes', async () => {
    const items = Array.from({ length: 67 }, (_, i) => 'item-' + i)
    let active = 0, peak = 0
    const seen: string[] = []
    await prepareUnits(items, async (item, i) => {
      peak = Math.max(peak, ++active)
      await Promise.resolve()
      expect(seen[i]).toBeUndefined()
      seen[i] = item
      active--
    })
    expect(peak).toBe(8)
    expect(active).toBe(0)
    expect(seen).toEqual(items)
    await prepareUnits([], async () => { throw Error('unexpected work') })
  })

  it('stops assigning units on failure, drains outstanding work and preserves the original error', async () => {
    let unblock!: () => void
    const barrier = new Promise<void>(resolve => { unblock = resolve })
    const written: number[] = []
    let settled = false
    const error = new Error('no space')
    const turn = prepareUnits(Array.from({ length: 20 }, (_, i) => i), async i => {
      if (!i) throw error
      await barrier
      if (i === 1) throw new Error('second error')
      written.push(i)
    }).finally(() => { settled = true })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(settled).toBe(false)
    unblock()
    await expect(turn).rejects.toBe(error)
    expect(written).toEqual([2, 3, 4, 5, 6, 7])
  })
})
