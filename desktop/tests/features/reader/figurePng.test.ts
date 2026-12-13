import { afterEach, describe, expect, it, vi } from 'vitest'
import { FigurePngEncoder } from '@features/reader/renderer/figurePng'

function setup(mode: 'ok' | 'error' | 'timeout' | 'invalid' | 'throw' = 'ok') {
  const controller = new AbortController()
  const close = vi.fn()
  const stop = vi.fn()
  const write = vi.fn()
  const received = new Uint8Array([7, 2, 8])
  const fallback = new Uint8Array([4, 0, 1])
  const toBlob = vi.fn((cb: BlobCallback) => cb(new Blob([fallback], { type: 'image/png' })))
  const canvas = { toBlob } as unknown as HTMLCanvasElement
  const fixture = { close }
  vi.stubGlobal('OffscreenCanvas', class {})
  vi.stubGlobal('createImageBitmap', vi.fn(async () => fixture))
  vi.stubGlobal('Worker', class {
    onmessage?: (message: { data: unknown }) => void
    onerror?: () => void
    postMessage(bitmap: unknown, transfer: unknown[]) {
      write(bitmap, transfer)
      if (mode === 'throw') throw Error('transfer')
      if (mode === 'error') this.onerror?.()
      if (mode === 'ok') this.onmessage?.({ data: received.buffer })
      if (mode === 'invalid') this.onmessage?.({ data: new ArrayBuffer(0) })
    }
    terminate = stop
  })
  const encoder = new FigurePngEncoder()
  const encode = () => encoder.encode(canvas, controller.signal)
  return { encode, encoder, controller, close, toBlob, received, fallback, stop, write, fixture }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('whole figure encoding', () => {
  it('transfers an owned bitmap and returns untouched bytes without a base64 copy', async () => {
    const { encode, encoder, close, toBlob, received, stop, write, fixture } = setup()
    expect((await encode()).buffer).toBe(received.buffer)
    expect((await encode()).buffer).toBe(received.buffer)
    expect(write).toHaveBeenCalledWith(fixture, [fixture])
    expect(close).toHaveBeenCalledTimes(2)
    expect(toBlob).not.toHaveBeenCalled()
    encoder.dispose()
    encoder.dispose()
    expect(stop).toHaveBeenCalledOnce()
  })

  it.each(['throw', 'error', 'invalid', 'timeout'] as const)('keeps the original PNG path after %s', async mode => {
    vi.useFakeTimers()
    const { encode, encoder, close, toBlob, fallback, stop, write } = setup(mode)
    const pending = encode()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await pending).toEqual(fallback)
    expect(await encode()).toEqual(fallback)
    encoder.dispose()
    expect(close).toHaveBeenCalledOnce()
    expect(stop).toHaveBeenCalledOnce()
    expect(write).toHaveBeenCalledOnce()
    expect(toBlob).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels a running encoder immediately, with no fallback or late retry', async () => {
    vi.useFakeTimers()
    const { encode, controller, close, stop, toBlob, write } = setup('timeout')
    const task = encode()
    await vi.advanceTimersByTimeAsync(1)
    expect(write).toHaveBeenCalledOnce()
    controller.abort()
    await expect(task).rejects.toBe(controller.signal.reason)
    expect(close).toHaveBeenCalledOnce()
    expect(stop).toHaveBeenCalledOnce()
    expect(toBlob).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
