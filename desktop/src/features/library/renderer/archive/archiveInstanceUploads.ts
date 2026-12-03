import type { InstancedBufferAttribute } from 'three'

/** Layout rewrites every drawn slot, packed from zero, while the pool also holds unseen slots. */
export function markDrawnInstances(attribute: InstancedBufferAttribute | null | undefined, count: number): void {
  if (!attribute || count === 0) return
  // A layout can run again before rendering. Only the latest draw prefix needs to reach the GPU.
  attribute.clearUpdateRanges()
  attribute.addUpdateRange(0, count * attribute.itemSize)
  attribute.needsUpdate = true
}
