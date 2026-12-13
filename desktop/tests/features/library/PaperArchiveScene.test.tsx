// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PaperArchiveScene, entryScanTime, type ArchivePalette, type PaperArchiveSceneOptions } from '../../../src/features/library/renderer/archive/PaperArchiveScene'
import { ArchivePlaneMomentum } from '../../../src/features/library/renderer/archive/archiveMotion'
import { buildArchiveColumns } from '../../../src/features/library/renderer/archive/archiveShelves'
import type { DetailCoverHandle } from '../../../src/features/library/renderer/archive/archiveSceneConfig'

const gpu = vi.hoisted(() => ({ upload: vi.fn() }))

// Keep the production scene, simulation and scheduler; replace only GPU and model I/O.
vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof import('three')>()
  return {
    ...actual,
    WebGLRenderer: class {
      domElement = document.createElement('canvas')
      shadowMap = { enabled: false, type: 0 }
      info = { render: { triangles: 100 } }
      capabilities = { getMaxAnisotropy: () => 8 }
      size = new actual.Vector2()
      ratio = 1
      setPixelRatio(value: number): void { this.ratio = value }
      getPixelRatio(): number { return this.ratio }
      getContext(): object { return { getExtension: () => null } }
      getSize(target: import('three').Vector2): import('three').Vector2 { return target.copy(this.size) }
      setSize = vi.fn((width: number, height: number) => { this.size.set(width, height) })
      render = vi.fn()
      initTexture = gpu.upload
      compileAsync = vi.fn(async () => undefined)
      dispose = vi.fn()
      forceContextLoss = vi.fn()
    },
    PMREMGenerator: class {
      fromScene(): object { return { texture: new actual.Texture() } }
      dispose(): void { /* No GPU in this fixture. */ }
    }
  }
})
vi.mock('../../../src/features/library/renderer/archive/assets/archive-shell.glb?inline', () => ({ default: 'data:application/octet-stream;base64,' }))
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', async () => {
  const { Group, Mesh, BoxGeometry, MeshStandardMaterial } = await import('three')
  return {
    GLTFLoader: class {
      async parseAsync(): Promise<object> {
        const group = new Group()
        for (const name of ['Frosted_Polymer', 'Ivory_Edges', 'Index_Inlay', 'Titanium_Fasteners', 'Optical_Diffuser']) {
          const material = new MeshStandardMaterial()
          material.name = name
          group.add(new Mesh(new BoxGeometry(5, 3.7, 0.3), material))
        }
        return { scene: group }
      }
    }
  }
})

const palette: ArchivePalette = {
  background: '#ffffff', floor: '#dddddd', card: '#ffffff', cardSelected: '#ffffff',
  edge: '#ffffff', accent: '#5555dd',
  index: { done: '#dddddd', active: '#5555dd', partial: '#ddaa33', failed: '#dd3333', empty: '#dddddd' }
}
let archive: PaperArchiveScene
let frames: Map<number, FrameRequestCallback>
let nextFrame: number

beforeEach(() => {
  gpu.upload.mockReset()
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  frames = new Map()
  nextFrame = 0
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback)
    return nextFrame
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) =>
    kind === '2d' ? { drawImage: vi.fn() } : null) as HTMLCanvasElement['getContext'])
})
afterEach(() => {
  archive?.dispose()
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function createArchive(options: Partial<PaperArchiveSceneOptions> = {}): Promise<void> {
  const host = document.createElement('div')
  Object.defineProperties(host, { clientWidth: { value: 1100 }, clientHeight: { value: 700 } })
  document.body.appendChild(host)
  archive = new PaperArchiveScene({ container: host, palette, reducedMotion: false, onSelect: vi.fn(), onActivate: vi.fn(), ...options })
  archive.setShelves(buildArchiveColumns(Array.from({ length: 37 }, (_, index) => ({
    id: String(index), sourceHash: `source-${index}`, displayName: `Paper ${index}`, originalName: `${index}.pdf`, createdAt: '2026-10-07T12:00:00Z',
    workflow: { status: 'completed' as const, progress: 100, activeJobKind: null, error: null }
  }))))
  await vi.waitFor(() => expect(host.querySelector('canvas')?.getAttribute('data-archive-state')).toBe('ready'))
}

function step(milliseconds: number): void {
  vi.advanceTimersByTime(milliseconds)
  const pending = [...frames]
  frames.clear()
  for (const [, callback] of pending) callback(performance.now())
}

function advance(milliseconds: number): void {
  for (let elapsed = 0; elapsed < milliseconds; elapsed += 1000 / 60) step(1000 / 60)
}

function pointer(canvas: HTMLCanvasElement, type: string, x: number, y = 100): void {
  const event = new Event(type)
  Object.assign(event, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: x, clientY: y })
  canvas.dispatchEvent(event)
}

function completedCover(key: string): DetailCoverHandle {
  const canvas = document.createElement('canvas')
  canvas.width = 2262
  canvas.height = 1600
  canvas.dataset.archiveCover = 'spread'
  canvas.dataset.archiveCoverKey = key
  return { key, canvas, kind: 'spread', release: vi.fn() }
}

function pendingCover() {
  let resolve!: (cover: DetailCoverHandle) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<DetailCoverHandle>((accept, fail) => { resolve = accept; reject = fail })
  return { promise, resolve, reject }
}

describe('paper archive detail transitions', () => {
  it('guards extraction at the scene entry point until the selected paper is ready', async () => {
    const canOpenDetail = vi.fn(() => false)
    const onDetailPhase = vi.fn()
    await createArchive({ canOpenDetail, onDetailPhase })
    expect(archive.openDetail()).toBe(false)
    expect(archive.detailOpen).toBe(false)
    expect(onDetailPhase).not.toHaveBeenCalled()
    canOpenDetail.mockReturnValue(true)
    expect(archive.openDetail()).toBe(true)
  })
  it('retains the old selection while closing, then applies only the latest search target', async () => {
    const onSelect = vi.fn()
    const onDetailPhase = vi.fn()
    await createArchive({ onSelect, onDetailPhase })
    archive.openDetail()
    // Lift and camera turn, then the ~2.3 s decryption.
    advance(3600)
    expect(archive.detailReady).toBe(true)
    const original = onSelect.mock.lastCall?.[1].id
    onSelect.mockClear()
    archive.navigate('row', 1)
    archive.navigate('row', 1)
    expect(onDetailPhase).toHaveBeenLastCalledWith('closing')
    advance(100)
    expect(onSelect).not.toHaveBeenCalled()
    expect(archive.detailOpen).toBe(true)
    archive.focusPaper('36')
    advance(250)
    expect(onSelect).toHaveBeenCalledOnce()
    expect(onSelect.mock.lastCall?.[1].id).toBe('36')
    expect(original).not.toBe('36')
    expect(onDetailPhase).toHaveBeenLastCalledWith('closed')
    expect(archive.detailOpen).toBe(false)
    expect(frames.size).toBeLessThanOrEqual(1)
  })

  it('accumulates navigation without selecting intermediate papers', async () => {
    const onSelect = vi.fn()
    await createArchive({ onSelect })
    archive.openDetail()
    advance(500)
    onSelect.mockClear()
    archive.navigate('row', 1)
    archive.navigate('row', 1)
    advance(350)
    expect(onSelect).toHaveBeenCalledOnce()
    expect(onSelect.mock.lastCall?.[0]).toEqual({ lane: 0, row: 2 })
  })

  it('reopens from its current pose and cancels a queued selection', async () => {
    const onSelect = vi.fn()
    await createArchive({ onSelect })
    archive.openDetail()
    advance(2400)
    onSelect.mockClear()
    archive.navigate('row', 1)
    advance(150)
    const state = archive as unknown as { detail: number; reveal: number }
    const pose = { detail: state.detail, reveal: state.reveal }
    expect(archive.openDetail()).toBe(true)
    expect({ detail: state.detail, reveal: state.reveal }).toEqual(pose)
    advance(2400)
    expect(archive.detailReady).toBe(true)
    expect(onSelect).not.toHaveBeenCalled()
    archive.closeDetail()
    advance(350)
    expect(onSelect).not.toHaveBeenCalled()
    expect(archive.detailOpen).toBe(false)
  })

  it('handles immediate closing, reduced motion and removal of a queued paper', async () => {
    const onSelect = vi.fn()
    await createArchive({ onSelect })
    archive.openDetail()
    archive.closeDetail()
    advance(350)
    expect(archive.detailOpen).toBe(false)
    archive.openDetail()
    archive.focusPaper('36')
    const state = archive as unknown as { shelves: Parameters<PaperArchiveScene['setShelves']>[0] }
    archive.setShelves(state.shelves.map((shelf) => ({ ...shelf, papers: shelf.papers.filter((paper) => paper.id !== '36') })))
    onSelect.mockClear()
    archive.setReducedMotion(true)
    expect(archive.detailOpen).toBe(false)
    expect(onSelect).not.toHaveBeenCalled()
    archive.openDetail()
    archive.focusPaper('5')
    expect(archive.detailOpen).toBe(false)
    expect(onSelect.mock.lastCall?.[1].id).toBe('5')
    archive.dispose()
    expect(frames.size).toBe(0)
  })

  it('never treats detail dragging or pointer cancellation as a click', async () => {
    const onActivate = vi.fn()
    await createArchive({ onActivate })
    archive.openDetail()
    advance(2400)
    const canvas = document.querySelector('canvas')!
    canvas.setPointerCapture = vi.fn()
    canvas.hasPointerCapture = () => false
    canvas.releasePointerCapture = vi.fn()
    const state = archive as unknown as { selected: { lane: number; row: number }; pickCell(): { lane: number; row: number } | null }
    const pick = vi.spyOn(state, 'pickCell').mockImplementation(() => state.selected)
    pointer(canvas, 'pointerdown', 100)
    pointer(canvas, 'pointermove', 130)
    pointer(canvas, 'pointermove', 100)
    pointer(canvas, 'pointerup', 100)
    expect(onActivate).not.toHaveBeenCalled()
    // Even without a delivered pointermove, a displaced release is not a click.
    pointer(canvas, 'pointerdown', 100)
    pointer(canvas, 'pointerup', 130)
    for (const type of ['pointercancel', 'lostpointercapture']) {
      pointer(canvas, 'pointerdown', 100)
      pointer(canvas, type, 100)
      pointer(canvas, 'pointerup', 100)
    }
    expect(onActivate).not.toHaveBeenCalled()
    expect(archive.detailReady).toBe(true)
    pointer(canvas, 'pointerdown', 100)
    pointer(canvas, 'pointerup', 101)
    expect(onActivate).toHaveBeenCalledOnce()
    pick.mockReturnValue(null)
    pointer(canvas, 'pointerdown', 100)
    pointer(canvas, 'pointermove', 130)
    pointer(canvas, 'pointerup', 130)
    expect(archive.detailReady).toBe(true)
    pointer(canvas, 'pointerdown', 100)
    pointer(canvas, 'pointerup', 100)
    expect(archive.detailReady).toBe(false)
    advance(350)
    expect(archive.detailOpen).toBe(false)
  })
})

describe('complete covers before extraction', () => {
  it('keeps cold clicks closed and deduplicated until the complete spread is uploaded', async () => {
    const pending = pendingCover()
    const prepareDetailCover = vi.fn(() => pending.promise)
    const onDetailPhase = vi.fn()
    await createArchive({ prepareDetailCover, onDetailPhase })
    expect(archive.openDetail()).toBe(true)
    expect(archive.openDetail()).toBe(true)
    expect(prepareDetailCover).toHaveBeenCalledOnce()
    expect(archive.detailPreparing).toBe(true)
    expect(archive.detailOpen).toBe(false)
    advance(1500)
    expect(onDetailPhase).not.toHaveBeenCalled()
    expect(gpu.upload).not.toHaveBeenCalled()
    const cover = completedCover('complete-cold-spread')
    pending.resolve(cover)
    await pending.promise
    expect(archive.detailPreparing).toBe(false)
    expect(onDetailPhase).toHaveBeenLastCalledWith('opening')
    expect(gpu.upload).toHaveBeenCalledOnce()
    expect(gpu.upload.mock.invocationCallOrder[0]).toBeLessThan(onDetailPhase.mock.invocationCallOrder[0]!)
    expect(document.querySelector('canvas')?.dataset).toMatchObject({ archiveCover: 'spread', archiveCoverKey: cover.key,
      archiveCoverWidth: '2262', archiveCoverHeight: '1600' })
    expect(cover.release).not.toHaveBeenCalled()
  })

  it('opens a hot spread synchronously after GPU upload and releases its pin on close', async () => {
    const cover = completedCover('hot-spread')
    const prepareDetailCover = vi.fn()
    const onDetailPhase = vi.fn()
    await createArchive({ getDetailCover: () => cover, prepareDetailCover, onDetailPhase })
    expect(archive.openDetail()).toBe(true)
    expect(archive.detailOpen).toBe(true)
    expect(archive.detailPreparing).toBe(false)
    expect(prepareDetailCover).not.toHaveBeenCalled()
    expect(gpu.upload.mock.invocationCallOrder[0]).toBeLessThan(onDetailPhase.mock.invocationCallOrder[0]!)
    archive.closeDetail()
    advance(350)
    expect(cover.release).toHaveBeenCalledOnce()
    expect(archive.detailOpen).toBe(false)
  })

  it('aborts a prior paper and releases its late cover without opening over a new selection', async () => {
    const pending = pendingCover()
    const prepareDetailCover = vi.fn((_paper, _signal: AbortSignal) => pending.promise)
    const onDetailPhase = vi.fn()
    await createArchive({ prepareDetailCover, onDetailPhase })
    archive.openDetail()
    const signal = prepareDetailCover.mock.calls[0]![1]
    archive.focusPaper('36', { instant: true })
    expect(signal.aborted).toBe(true)
    expect(archive.detailPreparing).toBe(false)
    const late = completedCover('old-paper')
    pending.resolve(late)
    await pending.promise
    expect(late.release).toHaveBeenCalledOnce()
    expect(onDetailPhase).not.toHaveBeenCalled()
    expect(gpu.upload).not.toHaveBeenCalled()
  })

  it('aborts preparation when the selected paper revision changes', async () => {
    const pending = pendingCover()
    const prepareDetailCover = vi.fn((_paper, _signal: AbortSignal) => pending.promise)
    await createArchive({ prepareDetailCover })
    archive.openDetail()
    const signal = prepareDetailCover.mock.calls[0]![1]
    const state = archive as unknown as { shelves: Parameters<PaperArchiveScene['setShelves']>[0] }
    archive.setShelves(state.shelves.map(shelf => ({ ...shelf,
      papers: shelf.papers.map(paper => ({ ...paper, updatedAt: '2026-10-26T01:00:00Z' })) })))
    expect(signal.aborted).toBe(true)
    const late = completedCover('old-revision')
    pending.resolve(late)
    await pending.promise
    expect(late.release).toHaveBeenCalledOnce()
    expect(archive.detailOpen).toBe(false)
    expect(gpu.upload).not.toHaveBeenCalled()
  })

  it('cancels a cold opening immediately on close and releases a late result', async () => {
    const pending = pendingCover()
    const prepareDetailCover = vi.fn((_paper, _signal: AbortSignal) => pending.promise)
    const onDetailPhase = vi.fn()
    await createArchive({ prepareDetailCover, onDetailPhase })
    archive.openDetail()
    archive.closeDetail()
    expect(prepareDetailCover.mock.calls[0]![1].aborted).toBe(true)
    expect(archive.detailPreparing).toBe(false)
    const late = completedCover('closed-before-ready')
    pending.resolve(late)
    await pending.promise
    expect(late.release).toHaveBeenCalledOnce()
    expect(onDetailPhase).not.toHaveBeenCalled()
  })

  it('aborts a disposed scene and never uploads its late cover', async () => {
    const pending = pendingCover()
    const prepareDetailCover = vi.fn((_paper, _signal: AbortSignal) => pending.promise)
    await createArchive({ prepareDetailCover })
    archive.openDetail()
    archive.dispose()
    expect(prepareDetailCover.mock.calls[0]![1].aborted).toBe(true)
    const late = completedCover('disposed-before-ready')
    pending.resolve(late)
    await pending.promise
    expect(late.release).toHaveBeenCalledOnce()
    expect(gpu.upload).not.toHaveBeenCalled()
    expect(frames.size).toBe(0)
  })

  it('keeps preparation failures closed and allows a later retry', async () => {
    const prepareDetailCover = vi.fn().mockRejectedValueOnce(new Error('decode failed'))
    const onDetailCoverError = vi.fn()
    const onDetailPhase = vi.fn()
    await createArchive({ prepareDetailCover, onDetailCoverError, onDetailPhase })
    archive.openDetail()
    await Promise.resolve()
    expect(archive.detailPreparing).toBe(false)
    expect(archive.detailOpen).toBe(false)
    expect(onDetailCoverError).toHaveBeenCalledOnce()
    expect(onDetailPhase).not.toHaveBeenCalled()
    prepareDetailCover.mockResolvedValueOnce(completedCover('retry-complete'))
    archive.openDetail()
    await Promise.resolve()
    expect(archive.detailOpen).toBe(true)
  })

  it('keeps a timed-out preparation closed and releases its eventual result', async () => {
    const pending = pendingCover()
    const prepareDetailCover = vi.fn((_paper, _signal: AbortSignal) => pending.promise)
    const onDetailCoverError = vi.fn()
    await createArchive({ prepareDetailCover, onDetailCoverError })
    archive.openDetail()
    vi.advanceTimersByTime(30_000)
    expect(prepareDetailCover.mock.calls[0]![1].aborted).toBe(true)
    expect(archive.detailPreparing).toBe(false)
    expect(archive.detailOpen).toBe(false)
    expect(onDetailCoverError).toHaveBeenCalledWith(expect.stringContaining('超时'))
    const late = completedCover('after-timeout')
    pending.resolve(late)
    await pending.promise
    expect(late.release).toHaveBeenCalledOnce()
    expect(gpu.upload).not.toHaveBeenCalled()
  })

  it('keeps hot GPU upload failures closed and releases the failed cover pin', async () => {
    const cover = completedCover('GPU-failed')
    const onDetailCoverError = vi.fn()
    const onDetailPhase = vi.fn()
    await createArchive({ getDetailCover: () => cover, onDetailCoverError, onDetailPhase })
    gpu.upload.mockImplementationOnce(() => { throw new Error('GPU upload failed') })
    expect(() => archive.openDetail()).not.toThrow()
    expect(cover.release).toHaveBeenCalledOnce()
    expect(archive.detailOpen).toBe(false)
    expect(onDetailPhase).not.toHaveBeenCalled()
    expect(onDetailCoverError).toHaveBeenCalledOnce()
  })
})

describe('paper archive scheduling', () => {
  it('stops drag momentum when search focuses a paper', async () => {
    await createArchive()
    const state = archive as unknown as { momentum: ArchivePlaneMomentum | null }
    state.momentum = new ArchivePlaneMomentum({ lane: 0, row: 0 }, { lane: 3, row: 12 })
    expect(archive.focusPaper('36')).toBe(true)
    expect(state.momentum).toBeNull()
    for (let frame = 0; frame < 30; frame++) step(1000 / 60)
    // Activating after the old inertia would have run must still open the search target.
    const activate = vi.fn()
    const options = (archive as unknown as { options: { onActivate: typeof activate } }).options
    options.onActivate = activate
    archive.activate()
    expect(activate).toHaveBeenCalledWith(expect.objectContaining({ id: '36' }))
  })

  it('keeps one frame loop when coasting selects new cells during update', async () => {
    await createArchive()
    // Reproduce the release of a drag; followTrack -> select -> wake runs inside tick.
    const state = archive as unknown as { momentum: ArchivePlaneMomentum | null }
    state.momentum = new ArchivePlaneMomentum({ lane: 0, row: 0 }, { lane: 3, row: 12 })
    for (let frame = 0; frame < 180; frame++) {
      step(1000 / 165)
      expect(frames.size).toBe(1)
    }
    expect(archive.getStats().fps).toBeGreaterThanOrEqual(50)
    expect(archive.getStats().fps).toBeLessThanOrEqual(60)
    archive.dispose()
    expect(frames.size).toBe(0)
  })

  it('counts a half-open second at microsecond precision without capping real renders', async () => {
    await createArchive()
    const state = archive as unknown as { presentedTimes: number[] }
    const now = performance.now()
    state.presentedTimes = [now - 1000, now - 999.99999, now - 999.999, now - 16, now]
    expect(archive.getStats().fps).toBe(3)
    state.presentedTimes = Array.from({ length: 83 }, (_, i) => now - i * 12)
    expect(archive.getStats().fps).toBe(83)
  })

  it('wakes idle breathing using wall time while the animation clock is stopped', async () => {
    await createArchive()
    const state = archive as unknown as { clock: number; lastInteraction: number; idleGain: number }
    // Let entry and springs settle without becoming idle, then stop all interaction.
    for (let frame = 0; frame < 600; frame++) {
      state.lastInteraction = performance.now()
      step(1000 / 60)
    }
    expect(frames.size).toBe(0)
    const sleepingClock = state.clock
    vi.advanceTimersByTime(2600)
    expect(state.clock).toBe(sleepingClock)
    expect(frames.size).toBe(1)
    step(1000 / 60)
    expect(state.idleGain).toBeGreaterThan(0)
    expect(frames.size).toBe(1)
  })

  it('does not start idle breathing with reduced motion enabled', async () => {
    await createArchive()
    archive.setReducedMotion(true)
    for (let frame = 0; frame < 600; frame++) step(1000 / 60)
    expect(frames.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('archive entry and detail framing', () => {
  it('shortens only the flat stretch of the entry scan', () => {
    expect(entryScanTime(0.5)).toBe(0.5)
    expect(entryScanTime(3)).toBeCloseTo(4.25)
    let previous = -Infinity
    for (let time = 0; time <= 4; time += 0.01) {
      const scan = entryScanTime(time)
      expect(scan).toBeGreaterThan(previous)
      previous = scan
    }
  })

  it('reports where the extracted card will sit so the panel can match its height', async () => {
    const onDetailFrame = vi.fn()
    await createArchive({ onDetailFrame })
    const frame = onDetailFrame.mock.lastCall?.[0]
    expect(frame.top).toBeGreaterThan(0)
    expect(frame.bottom - frame.top).toBeGreaterThan(300)
    expect(frame.right).toBeLessThan(1100 * 0.6)
  })
})
