/** Encode at the rendered resolution without waiting for idle time on the UI thread. */
export type FigurePngResponse = ArrayBuffer | null

function send(bytes: FigurePngResponse): void {
  globalThis.postMessage(bytes, { transfer: bytes ? [bytes] : [] })
}

globalThis.onmessage = async ({ data: bitmap }: MessageEvent<ImageBitmap>): Promise<void> => {
  let scratch: OffscreenCanvas | undefined
  try {
    scratch = new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = scratch.getContext('bitmaprenderer')
    if (!context) throw new Error('无法接收整图')
    context.transferFromImageBitmap(bitmap)
    const png = await scratch.convertToBlob({ type: 'image/png' })
    const data = await png.arrayBuffer()
    send(data)
  } catch {
    send(null)
  } finally {
    bitmap.close()
    if (scratch) { scratch.width = 0; scratch.height = 0 }
  }
}
