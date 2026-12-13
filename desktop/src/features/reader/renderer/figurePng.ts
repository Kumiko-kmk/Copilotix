import type { FigurePngResponse } from './figurePng.worker'

const LIMIT = 32 * 1024 * 1024

/** Each sequential crop pass owns one lazy encoder. Fall back to the original
 * canvas on a platform without worker-side PNG support. No resampling.
 */
export class FigurePngEncoder {
  private worker?: Worker
  private disabled = false

  dispose(): void {
    this.worker?.terminate()
    this.worker = undefined
  }

  async encode(canvas: HTMLCanvasElement, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
    signal.throwIfAborted()
    if (!this.disabled && typeof OffscreenCanvas === 'function' && typeof Worker === 'function') {
      try {
        const worker = this.worker ??= new Worker(new URL('./figurePng.worker.ts', import.meta.url), { type: 'module' })
        const bitmap = await createImageBitmap(canvas)
        try {
          signal.throwIfAborted()
          const data = await new Promise<ArrayBuffer>((resolve, reject) => {
            const fail = (): void => reject(new Error('无法编码整图'))
            const timer = setTimeout(() => { clear(); fail() }, 5_000)
            const clear = (): void => {
              clearTimeout(timer)
              signal.removeEventListener('abort', cancel)
              worker.onerror = worker.onmessageerror = worker.onmessage = null
            }
            const cancel = (): void => { clear(); reject(signal.reason) }
            signal.addEventListener('abort', cancel, { once: true })
            worker.onerror = worker.onmessageerror = () => { clear(); fail() }
            worker.onmessage = ({ data }: MessageEvent<FigurePngResponse>) => {
              clear()
              if (data instanceof ArrayBuffer && data.byteLength > 0 && data.byteLength <= LIMIT) resolve(data)
              else fail()
            }
            try { worker.postMessage(bitmap, [bitmap]) } catch { clear(); fail() }
          })
          return new Uint8Array(data)
        } finally { bitmap.close() }
      } catch {
        this.dispose()
        signal.throwIfAborted()
        this.disabled = true
      }
    }
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!blob || blob.size > LIMIT) throw new Error('无法编码整图')
    return new Uint8Array(await blob.arrayBuffer())
  }
}
