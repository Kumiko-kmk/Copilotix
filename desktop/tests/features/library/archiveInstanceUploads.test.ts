import { InstancedBufferAttribute } from 'three'
import { WebGLAttributes } from 'three/src/renderers/webgl/WebGLAttributes.js'
import { describe, expect, it } from 'vitest'
import { markDrawnInstances } from '../../../src/features/library/renderer/archive/archiveInstanceUploads'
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
