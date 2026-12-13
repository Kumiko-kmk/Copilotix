import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist'

pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).toString()

interface PdfProgress { loaded: number; total: number }
interface PdfCallbacks {
  onProgress?(progress: PdfProgress): void
  onPassword?(): void
}
interface CacheEntry {
  close(): void
  promise: Promise<PDFDocumentProxy>
  references: number
  callbacks: Set<PdfCallbacks>
}

const entries = new Map<string, CacheEntry>()
// Share parsing and compiled worker code during browsing. After the last
// document AND any import previews have shut down, reclaim fonts, images and
// parser heaps. A new lease during the grace period cancels termination.
const WORKER_IDLE_MS = 1_200
let sharedWorker: pdfjs.PDFWorker | null = null
let idleTimer: ReturnType<typeof setTimeout> | undefined
let users = 0

export function openPdfTask(options: { data: Uint8Array; stopAtErrors: boolean } |
  { url: string; rangeChunkSize: number; canvasMaxAreaInBytes: number }): { task: PDFDocumentLoadingTask; close(): void } {
  if (idleTimer) clearTimeout(idleTimer)
  if (!sharedWorker || sharedWorker.destroyed) sharedWorker = new pdfjs.PDFWorker()
  users++
  const worker = sharedWorker
  const release = (): void => {
    if (--users || worker !== sharedWorker) return
    idleTimer = setTimeout(() => {
      idleTimer = undefined
      if (users || worker !== sharedWorker) return
      sharedWorker = null
      if (!worker.destroyed) worker.destroy()
    }, WORKER_IDLE_MS)
  }
  try {
    const task = pdfjs.getDocument({ ...options, worker })
    let closed = false
    return { task, close() {
      if (closed) return
      closed = true
      void Promise.resolve().then(() => task.destroy()).then(release, release)
    } }
  } catch (error) {
    release()
    throw error
  }
}

const PDF_RANGE_CHUNK_SIZE = 128 * 1024
const PDF_IMAGE_CANVAS_MAX_BYTES = 32 * 1024 * 1024

export interface PdfDocumentHandle {
  promise: Promise<PDFDocumentProxy>
  release(): void
}

export function acquirePdfDocument(url: string, callbacks: PdfCallbacks = {}): PdfDocumentHandle {
  let entry = entries.get(url)
  if (!entry) {
    const { task, close } = openPdfTask({
      url,
      rangeChunkSize: PDF_RANGE_CHUNK_SIZE,
      canvasMaxAreaInBytes: PDF_IMAGE_CANVAS_MAX_BYTES
    })
    entry = { close, promise: task.promise, references: 0, callbacks: new Set() }
    const stableEntry = entry
    task.onProgress = (progress) => stableEntry.callbacks.forEach((listener) => listener.onProgress?.(progress))
    task.onPassword = () => {
      stableEntry.callbacks.forEach((listener) => listener.onPassword?.())
      close()
    }
    entries.set(url, entry)
    void task.promise.catch(() => {
      if (entries.get(url) === stableEntry) entries.delete(url)
      close()
    })
  }
  entry.references += 1
  entry.callbacks.add(callbacks)
  let released = false
  return {
    promise: entry.promise,
    release: () => {
      if (released) return
      released = true
      const current = entries.get(url)
      if (!current || current !== entry) return
      current.callbacks.delete(callbacks)
      current.references -= 1
      if (current.references <= 0) {
        entries.delete(url)
        current.close()
      }
    }
  }
}
