import { Box3, Frustum, InstancedBufferAttribute, Matrix4, Vector3 } from 'three'
import { WebGLAttributes } from 'three/src/renderers/webgl/WebGLAttributes.js'
import { describe, expect, it } from 'vitest'
import { ArchiveInstanceLayout, markDrawnInstances } from '../../../src/features/library/renderer/archive/archiveInstanceUploads'
import { LANE_RADIUS, POOL_SIZE, ROW_RADIUS } from '../../../src/features/library/renderer/archive/archiveSceneConfig'

/** Record bytes at Three.js's WebGL boundary, excluding initial GPU storage allocation. */
function recordUploads() {
  let bytes = 0
  const gl = {
    createBuffer: () => ({}),
    bindBuffer: () => {},
    bufferData: () => {},
    bufferSubData: (_target: number, _offset: number, array: Float32Array, start = 0, count = array.length - start) => {
      bytes += count * array.BYTES_PER_ELEMENT
    }
  }
  const gpu = new WebGLAttributes(gl as unknown as WebGL2RenderingContext)
  const attributes = [16, 3, 3].map(size => new InstancedBufferAttribute(new Float32Array(POOL_SIZE * size), size))
  const upload = () => {
    bytes = 0
    for (const attribute of attributes) gpu.update(attribute, 0x8892)
    return bytes
  }
  upload()
  return { attributes, upload }
}

describe('archive instance uploads', () => {
  it('bounds the matrix and both color transfers by the drawn prefix after allocation', () => {
    const { attributes, upload } = recordUploads()
    const bytesPerCard = (16 + 3 + 3) * Float32Array.BYTES_PER_ELEMENT
    const browseSlots = (LANE_RADIUS * 2 + 1) * (ROW_RADIUS * 2 + 1)
    for (const attribute of attributes) attribute.needsUpdate = true
    expect(upload()).toBe(POOL_SIZE * bytesPerCard)
    for (const count of [browseSlots, 1, 0, POOL_SIZE]) {
      for (const attribute of attributes) markDrawnInstances(attribute, count)
      expect(upload()).toBe(count * bytesPerCard)
    }
  })

  it('replaces an unconsumed range when layout runs twice before a render', () => {
    const { attributes, upload } = recordUploads()
    for (const attribute of attributes) {
      markDrawnInstances(attribute, POOL_SIZE)
      markDrawnInstances(attribute, 2)
      expect(attribute.updateRanges).toEqual([{ start: 0, count: 2 * attribute.itemSize }])
    }
    expect(upload()).toBe(2 * (16 + 3 + 3) * Float32Array.BYTES_PER_ELEMENT)
  })
})

describe('archive card visibility and shadow packing', () => {
  const frustum = new Frustum().setFromProjectionMatrix(new Matrix4())
  const shell = new Box3(new Vector3(-0.1, -0.4, -0.1), new Vector3(0.1, 0.4, 0.1))
  const batch = () => {
    const layout = new ArchiveInstanceLayout()
    const matrices = new InstancedBufferAttribute(new Float32Array(6 * 16), 16)
    const add = (x: number, roll = 0) => layout.append(matrices, new Matrix4().makeRotationZ(roll).setPosition(x, 0, 0), shell, frustum)
    const positions = () => Array.from({ length: layout.commit(matrices) }, (_, slot) => matrices.array[slot * 16 + 12]!)
    return { layout, matrices, add, positions }
  }

  it('keeps the entire posed shell and a clip-plane guard, not just the card centre', () => {
    const { add, layout } = batch()
    expect(add(1.25)).toBe(-1)
    expect(add(1.25, Math.PI / 2)).toBe(0)
    expect(add(-1.1001)).toBe(1)
    expect(add(-1.11)).toBe(-1)
    expect(layout.visible).toBe(2)
    expect(shell.min.toArray()).toEqual([-0.1, -0.4, -0.1])
  })

  it('preserves colour order and every offscreen shadow across overlapping source and destination ranges', () => {
    const { add, layout, positions, matrices } = batch()
    expect([add(-4), add(0.5), add(2), add(4), add(-0.5)]).toEqual([-1, 0, -1, -1, 1])
    const data = positions()
    expect(data.slice(0, layout.visible)).toEqual([0.5, -0.5])
    expect(data.slice(layout.visible).sort((a, b) => a - b)).toEqual([-4, 2, 4])
    expect(matrices.updateRanges).toEqual([{ start: 0, count: 80 }])
    layout.reset()
    expect(add(-0.25)).toBe(0)
    expect(positions()).toEqual([-0.25])
    expect(matrices.updateRanges).toEqual([{ start: 0, count: 16 }])
  })

  it('can draw only shadows, an entirely visible pool, a mixed full pool or nothing', () => {
    for (let visible = 0; visible <= 6; visible++) {
      const { add, layout, positions } = batch()
      const xs = Array.from({ length: 6 }, (_, i) => i < visible ? i / 8 : 3 + i)
      xs.forEach(x => add(x))
      expect(positions().sort((a, b) => a - b)).toEqual(xs)
      expect(layout.visible).toBe(visible)
      layout.reset()
      expect(positions()).toEqual([])
    }
  })
})
