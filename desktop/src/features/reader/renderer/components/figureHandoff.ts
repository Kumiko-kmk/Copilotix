/**
 * Transfer detached canvases to the incoming Markdown pane during a tab
 * switch. Layout effects of the next pane run before the old figure effects
 * release their surfaces. No copy or new bitmap is made here.
 *
 * Outside that transition (e.g. leaving the reader) nothing is retained.
 * Exact region keys include the asset URL, page, box, page size and scale.
 */
interface Transfer {
  url: string
  surfaces: Map<string, HTMLCanvasElement>
  bytes: number
  end(): void
}
let current: Transfer | undefined
const LIMIT = 192 * 1024 * 1024

export function beginFigureHandoff(url: string): () => void {
  current?.end()
  const timer = setTimeout(end, 800)
  const transfer: Transfer = { url, surfaces: new Map(), bytes: 0, end }
  current = transfer
  function end(): void {
    if (current !== transfer) return
    clearTimeout(timer)
    current = undefined
    for (const canvas of transfer.surfaces.values()) clearSurface(canvas)
    transfer.surfaces.clear()
  }
  return end
}

export function clearSurface(canvas: HTMLCanvasElement): void {
  canvas.width = 0
  canvas.height = 0
}

export function offerSurface(url: string, key: string, canvas: HTMLCanvasElement): boolean {
  if (!current || current.url !== url || canvas.parentNode || current.surfaces.has(key)) return false
  const bytes = canvas.width * canvas.height * 4
  if (!bytes || bytes + current.bytes > LIMIT) return false
  current.surfaces.set(key, canvas)
  current.bytes += bytes
  return true
}

export function takeSurface(url: string, key: string): HTMLCanvasElement | undefined {
  if (!current || current.url !== url) return
  const canvas = current.surfaces.get(key)
  if (!canvas) return
  current.surfaces.delete(key)
  current.bytes -= canvas.width * canvas.height * 4
  return canvas
}
