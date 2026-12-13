import { AmbientLight, BufferGeometry, Color, DirectionalLight, DynamicDrawUsage, Float32BufferAttribute, Fog, Group, IcosahedronGeometry, InstancedMesh, LineBasicMaterial, LineSegments, Matrix4, MeshLambertMaterial, PerspectiveCamera, Quaternion, Scene, Vector3, WebGLRenderer } from 'three'
import type { PaperNetwork, ProjectedNode } from '../../core/paperNetwork'

export interface NetworkPalette {
  /** Every paper's colour, from the colour theme. */
  node: string
  /** The selected group. */
  accent: string
  ink: string
  surface: string
}

export type ProjectedPaper = Omit<ProjectedNode, 'width' | 'height' | 'forced'> & {
  /** Perspective scale for the paper's name: below 1 far away, above 1 up close. */
  scale: number
}

interface Handlers {
  /** Screen positions of every node, called after each rendered frame. */
  onFrame(points: readonly ProjectedPaper[]): void
  onClick(x: number, y: number): void
  onHover(x: number, y: number): void
  onContextLost(): void
}

const FOV = 38
const DRAG_RADIANS_PER_PIXEL = 0.0058
const KEY_ROTATION = 0.14
/** Share of the drag speed kept each second once released. */
const INERTIA_KEPT = 0.015
const ZOOM_RATE = 12
const SETTLED = 1e-3
/** A press that travels further is a drag, never a click (the archive's rule). */
const CLICK_TOLERANCE = 8
const NODE_HIT_RADIUS = 15
const NODE_RADIUS = 0.72
const HIGHLIGHT_SCALE = 1.35
const MIN_NAME_SCALE = 0.72
const MAX_NAME_SCALE = 1.45
/** Papers outside a selected group fade this far toward the page colour. */
const DIMMED = 0.72
const LINK_FLOOR = 0.05
const LINK_RANGE = 0.5
/** Beyond this many lines the web's overall opacity falls, so it does not fill in solid. */
const COMFORTABLE_LINKS = 500

const X_AXIS = new Vector3(1, 0, 0)
const Y_AXIS = new Vector3(0, 1, 0)

/**
 * Rotatable, zoomable 3D network. Draws only while something moves: a static view costs nothing,
 * like the archive itself. The rotation is a free quaternion, so the web can be turned over the
 * poles; names are the React layer's job, fed by onFrame. Fog fades the far side into the page.
 */
export class PaperNetworkScene {
  private readonly renderer: WebGLRenderer
  private readonly scene = new Scene()
  private readonly camera = new PerspectiveCamera(FOV, 1, 0.1, 4000)
  private readonly root = new Group()
  private readonly fog: Fog
  private readonly reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  private readonly spin = { x: 0, y: 0 }
  private readonly zoom = { current: 100, target: 100, min: 10, max: 400, fit: 100 }
  private readonly size = { width: 1, height: 1 }
  private network: PaperNetwork | null = null
  private meshes: { nodes: InstancedMesh; links: LineSegments } | null = null
  private highlight: ReadonlySet<number> | null = null
  private hovered: number | null = null
  private frame = 0
  private last = 0
  private dragging: { id: number; x: number; y: number; moved: number } | null = null
  private readonly observer: ResizeObserver
  private readonly vector = new Vector3()

  constructor(private readonly host: HTMLElement, private readonly palette: NetworkPalette, private readonly handlers: Handlers) {
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.setClearColor(0x000000, 0)
    this.fog = new Fog(palette.surface, 1, 2)
    this.scene.fog = this.fog
    this.scene.add(new AmbientLight(0xffffff, 2.1))
    const light = new DirectionalLight(0xffffff, 1.5)
    light.position.set(0.5, 0.8, 1)
    this.scene.add(light, this.root)
    host.appendChild(this.renderer.domElement)
    const canvas = this.renderer.domElement
    canvas.addEventListener('pointerdown', this.onPointerDown)
    canvas.addEventListener('pointermove', this.onPointerMove)
    canvas.addEventListener('pointerup', this.onPointerUp)
    canvas.addEventListener('pointercancel', this.onPointerCancel)
    canvas.addEventListener('wheel', this.onWheel, { passive: false })
    canvas.addEventListener('webglcontextlost', this.onContextLost)
    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(host)
    this.resize()
    // The network settles into view with a slow turn that decays on its own.
    if (!this.reduced) this.spin.y = 0.55
  }

  setNetwork(network: PaperNetwork): void {
    this.clearMeshes()
    this.network = network
    const nodes = new InstancedMesh(new IcosahedronGeometry(1, 3), new MeshLambertMaterial({ color: 0xffffff }), Math.max(1, network.nodes.length))
    nodes.count = network.nodes.length
    nodes.instanceMatrix.setUsage(DynamicDrawUsage)
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new Float32BufferAttribute(network.links.flatMap(({ a, b }) => [...network.nodes[a]!.position, ...network.nodes[b]!.position]), 3))
    geometry.setAttribute('color', new Float32BufferAttribute(new Float32Array(network.links.length * 8), 4))
    const links = new LineSegments(geometry, new LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }))
    this.root.add(links, nodes)
    this.meshes = { nodes, links }
    this.paint()
    this.fit()
    this.invalidate()
  }

  /** Emphasise a group's papers and the ties between them; null restores the whole web. */
  setHighlight(indexes: ReadonlySet<number> | null): void {
    this.highlight = indexes
    this.paint()
    this.invalidate()
  }

  setHovered(index: number | null): void {
    if (index === this.hovered || !this.meshes) return
    const previous = this.hovered
    this.hovered = index
    if (previous !== null) this.paintNode(previous)
    if (index !== null) this.paintNode(index)
    if (this.meshes.nodes.instanceColor) this.meshes.nodes.instanceColor.needsUpdate = true
    this.invalidate()
  }

  /** The front-most node under a point, within a comfortable click radius. */
  nodeAt(x: number, y: number): number | null {
    let best: number | null = null
    let bestDepth = Infinity
    for (const point of this.project()) {
      if (!point.visible || Math.hypot(point.x - x, point.y - y) > Math.max(NODE_HIT_RADIUS, point.radius)) continue
      if (point.depth < bestDepth) { best = point.index; bestDepth = point.depth }
    }
    return best
  }

  rotateStep(horizontal: number, vertical: number): void {
    this.applyRotation(horizontal * KEY_ROTATION, vertical * KEY_ROTATION)
    this.invalidate()
  }

  zoomBy(factor: number): void {
    this.zoom.target = Math.min(this.zoom.max, Math.max(this.zoom.min, this.zoom.target * factor))
    if (this.reduced) this.zoom.current = this.zoom.target
    this.invalidate()
  }

  invalidate(): void {
    if (this.frame) return
    this.last = this.last || performance.now()
    this.frame = requestAnimationFrame(this.tick)
  }

  dispose(): void {
    if (this.frame) cancelAnimationFrame(this.frame)
    this.frame = 0
    this.observer.disconnect()
    const canvas = this.renderer.domElement
    canvas.removeEventListener('pointerdown', this.onPointerDown)
    canvas.removeEventListener('pointermove', this.onPointerMove)
    canvas.removeEventListener('pointerup', this.onPointerUp)
    canvas.removeEventListener('pointercancel', this.onPointerCancel)
    canvas.removeEventListener('wheel', this.onWheel)
    canvas.removeEventListener('webglcontextlost', this.onContextLost)
    this.clearMeshes()
    this.renderer.dispose()
    this.renderer.forceContextLoss()
    canvas.remove()
  }

  private paintNode(index: number): void {
    const { nodes } = this.meshes!
    const selected = this.highlight?.has(index)
    const color = new Color(index === this.hovered ? this.palette.ink : selected ? this.palette.accent : this.palette.node)
    if (this.highlight && !selected && index !== this.hovered) color.lerp(new Color(this.palette.surface), DIMMED)
    nodes.setColorAt(index, color)
  }

  private paint(): void {
    if (!this.meshes || !this.network) return
    const { nodes, links } = this.meshes
    const matrix = new Matrix4()
    this.network.nodes.forEach((node, index) => {
      const scale = NODE_RADIUS * (this.highlight?.has(index) ? HIGHLIGHT_SCALE : 1)
      matrix.makeScale(scale, scale, scale).setPosition(node.position[0], node.position[1], node.position[2])
      nodes.setMatrixAt(index, matrix)
      this.paintNode(index)
    })
    nodes.instanceMatrix.needsUpdate = true
    if (nodes.instanceColor) nodes.instanceColor.needsUpdate = true
    const colors = links.geometry.getAttribute('color') as Float32BufferAttribute
    const base = new Color(this.palette.node).lerp(new Color(this.palette.ink), 0.3)
    const accent = new Color(this.palette.accent)
    const density = Math.min(1, Math.sqrt(COMFORTABLE_LINKS / Math.max(1, this.network.links.length)))
    this.network.links.forEach((link, index) => {
      const inside = Boolean(this.highlight?.has(link.a) && this.highlight.has(link.b))
      const tint = inside ? accent : base
      // Squaring keeps weak ties faint, so the strong ones read as the structure of the web.
      const related = LINK_FLOOR + LINK_RANGE * link.strength * link.strength
      const alpha = (this.highlight ? (inside ? Math.min(1, related * 2.2) : related * 0.14) : related) * density
      for (const vertex of [index * 2, index * 2 + 1]) colors.setXYZW(vertex, tint.r, tint.g, tint.b, alpha)
    })
    colors.needsUpdate = true
  }

  private clearMeshes(): void {
    if (!this.meshes) return
    for (const mesh of [this.meshes.nodes, this.meshes.links]) {
      this.root.remove(mesh)
      mesh.geometry.dispose()
      ;(mesh.material as MeshLambertMaterial | LineBasicMaterial).dispose()
    }
    this.meshes.nodes.dispose()
    this.meshes = null
    this.hovered = null
  }

  /** Frame the whole network; keeps the viewer's rotation across library changes. */
  private fit(): void {
    if (!this.network) return
    const radius = this.network.radius + 4
    const vertical = (FOV * Math.PI) / 360
    const horizontal = Math.atan(Math.tan(vertical) * this.camera.aspect)
    const distance = radius / Math.sin(Math.min(vertical, horizontal))
    this.zoom.min = Math.max(8, radius * 0.16)
    this.zoom.max = distance * 2
    this.zoom.target = this.zoom.current = this.zoom.fit = distance
    this.camera.far = distance * 6
    this.camera.updateProjectionMatrix()
  }

  private resize(): void {
    const width = Math.max(1, this.host.clientWidth)
    const height = Math.max(1, this.host.clientHeight)
    if (width === this.size.width && height === this.size.height) return
    this.size.width = width
    this.size.height = height
    this.renderer.setSize(width, height)
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    this.fit()
    this.invalidate()
  }

  private applyRotation(yaw: number, pitch: number): void {
    const turn = new Quaternion().setFromAxisAngle(Y_AXIS, yaw).premultiply(new Quaternion().setFromAxisAngle(X_AXIS, pitch))
    this.root.quaternion.premultiply(turn).normalize()
  }

  private readonly tick = (now: number): void => {
    this.frame = 0
    const dt = Math.min(0.05, Math.max(0, (now - this.last) / 1000))
    this.last = now
    let moving = false
    if (!this.dragging && (Math.abs(this.spin.x) > SETTLED || Math.abs(this.spin.y) > SETTLED)) {
      this.applyRotation(this.spin.y * dt, this.spin.x * dt)
      const kept = Math.pow(INERTIA_KEPT, dt)
      this.spin.x *= kept
      this.spin.y *= kept
      moving = true
    }
    const gap = this.zoom.target - this.zoom.current
    if (Math.abs(gap) > this.zoom.current * SETTLED) {
      this.zoom.current += gap * Math.min(1, ZOOM_RATE * dt)
      moving = true
    } else this.zoom.current = this.zoom.target
    this.camera.position.set(0, 0, this.zoom.current)
    this.camera.lookAt(0, 0, 0)
    this.camera.updateMatrixWorld()
    const radius = this.network?.radius ?? 1
    this.fog.near = this.zoom.current - radius * 0.2
    this.fog.far = this.zoom.current + radius * 2.4
    this.renderer.render(this.scene, this.camera)
    this.handlers.onFrame(this.project())
    if (moving) this.invalidate()
    else this.last = 0
  }

  private project(): ProjectedPaper[] {
    if (!this.network) return []
    this.root.updateMatrixWorld()
    this.camera.updateMatrixWorld()
    const pixels = (this.size.height / 2) / Math.tan((FOV * Math.PI) / 360)
    return this.network.nodes.map((node, index) => {
      const world = this.vector.set(node.position[0], node.position[1], node.position[2]).applyQuaternion(this.root.quaternion)
      const front = world.z >= 0
      const depth = this.camera.position.z - world.z
      world.project(this.camera)
      const near = Math.max(depth, this.camera.near)
      return {
        index, depth, front,
        x: (world.x + 1) * 0.5 * this.size.width,
        y: (1 - world.y) * 0.5 * this.size.height,
        radius: (NODE_RADIUS * pixels) / near,
        scale: Math.min(MAX_NAME_SCALE, Math.max(MIN_NAME_SCALE, this.zoom.fit / near)),
        visible: depth > this.camera.near
      }
    })
  }

  private local(event: PointerEvent | WheelEvent): { x: number; y: number } {
    const box = this.renderer.domElement.getBoundingClientRect()
    return { x: event.clientX - box.left, y: event.clientY - box.top }
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return
    this.renderer.domElement.setPointerCapture(event.pointerId)
    this.dragging = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: 0 }
    this.spin.x = this.spin.y = 0
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    const drag = this.dragging
    if (!drag || drag.id !== event.pointerId) {
      const point = this.local(event)
      this.handlers.onHover(point.x, point.y)
      return
    }
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    drag.x = event.clientX
    drag.y = event.clientY
    drag.moved += Math.hypot(dx, dy)
    if (drag.moved <= CLICK_TOLERANCE) return
    this.applyRotation(dx * DRAG_RADIANS_PER_PIXEL, dy * DRAG_RADIANS_PER_PIXEL)
    if (!this.reduced) {
      // Smoothed release speed, in radians per second at a nominal 60 Hz event rate.
      this.spin.y = this.spin.y * 0.7 + dx * DRAG_RADIANS_PER_PIXEL * 60 * 0.3
      this.spin.x = this.spin.x * 0.7 + dy * DRAG_RADIANS_PER_PIXEL * 60 * 0.3
    }
    this.invalidate()
  }

  private readonly onPointerUp = (event: PointerEvent): void => {
    const drag = this.dragging
    if (!drag || drag.id !== event.pointerId) return
    this.dragging = null
    if (drag.moved <= CLICK_TOLERANCE) {
      const point = this.local(event)
      this.handlers.onClick(point.x, point.y)
    }
    this.invalidate()
  }

  private readonly onPointerCancel = (): void => {
    this.dragging = null
    this.spin.x = this.spin.y = 0
  }

  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    // A trackpad pinch arrives as a wheel with ctrlKey and much smaller deltas.
    this.zoomBy(Math.exp(event.deltaY * (event.ctrlKey ? 0.01 : 0.0013)))
  }

  private readonly onContextLost = (event: Event): void => {
    event.preventDefault()
    this.handlers.onContextLost()
  }
}
