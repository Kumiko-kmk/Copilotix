import { Box3, type Frustum, type InstancedBufferAttribute, type Matrix4 } from 'three'

/** Layout rewrites every drawn slot, packed from zero, while the pool also holds unseen slots. */
export function markDrawnInstances(attribute: InstancedBufferAttribute | null | undefined, count: number): void {
  if (!attribute || count === 0) return
  // A layout can run again before rendering. Only the latest draw prefix needs to reach the GPU.
  attribute.clearUpdateRanges()
  attribute.addUpdateRange(0, count * attribute.itemSize)
  attribute.needsUpdate = true
}

/**
 * The broad sphere test includes motion and possible shadow casters.
 * Pack the actual visible shells first. Offscreen cards can still shadow
 * their neighbours, so keep their transforms for the diffuser alone.
 * All surfaces read prefixes of the same GPU buffer.
 */
export class ArchiveInstanceLayout {
  private readonly box = new Box3()
  visible = 0
  private offscreen = 0

  reset(): void {
    this.visible = 0
    this.offscreen = 0
  }

  /** Returns the colour slot, or -1 for a shadow-only transform. */
  append(attribute: InstancedBufferAttribute, matrix: Matrix4, shell: Box3, frustum: Frustum): number {
    // A small guard at the clip planes covers floating-point conversion.
    this.box.copy(shell).applyMatrix4(matrix).expandByScalar(0.001)
    const visible = frustum.intersectsBox(this.box)
    const slot = visible ? this.visible++ : attribute.count - ++this.offscreen
    matrix.toArray(attribute.array, slot * attribute.itemSize)
    return visible ? slot : -1
  }

  /** Compact the scratch tail before the single upload. The ranges can overlap. */
  commit(attribute: InstancedBufferAttribute): number {
    if (this.offscreen) {
      const stride = attribute.itemSize
      attribute.array.copyWithin(this.visible * stride, (attribute.count - this.offscreen) * stride)
    }
    const count = this.visible + this.offscreen
    markDrawnInstances(attribute, count)
    return count
  }
}
