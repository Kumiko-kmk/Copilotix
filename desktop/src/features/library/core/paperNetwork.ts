/**
 * The whole-library paper network: where each paper sits in 3D and which names show on screen.
 * Pure and deterministic, so the same library always opens to the same shape.
 *
 * Papers are alike nodes joined by their content relatedness (the cosine similarity the Utility
 * computes for categories). A force layout places related papers near each other; groups only
 * seed the starting positions and answer the group buttons.
 */

export interface NetworkGroup {
  key: string
  paperIds: readonly string[]
}

/** Relatedness of two papers, 0–1, by id. */
export interface NetworkRelation {
  a: string
  b: string
  weight: number
}

export interface NetworkNode {
  id: string
  group: number
  position: readonly [number, number, number]
}

export interface NetworkLink {
  a: number
  b: number
  /** Relatedness relative to the library's strongest pair, in (0, 1]. */
  strength: number
}

export interface PaperNetwork {
  nodes: NetworkNode[]
  links: NetworkLink[]
  /** Keys of the groups, in `group` index order. */
  groupKeys: string[]
  /** Distance from the origin to the farthest node. */
  radius: number
}

type Vector = readonly [number, number, number]

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
const CLUSTER_DENSITY = 4.4
const JITTER = 0.7

const REST_NEAR = 5
const REST_FAR = 24
const SPRING = 0.07
const REPULSION = 130
const GRAVITY = 0.012
const MAX_STEP = 2.4
/** Force evaluations allowed per layout: about 100 ms, whatever the size of the library. */
const FORCE_BUDGET = 16_000_000
const MIN_ITERATIONS = 24
const MAX_ITERATIONS = 280
/** Above this, each node repels an evenly spaced sample, scaled up to stand for the rest. */
const REPULSION_PEERS = 400

/** Evenly spread unit directions; one direction for a lone point. */
function sphereDirection(index: number, count: number): Vector {
  const y = count > 1 ? 1 - ((index + 0.5) * 2) / count : 0
  const ring = Math.sqrt(Math.max(0, 1 - y * y))
  const angle = index * GOLDEN_ANGLE
  return [Math.cos(angle) * ring, y, Math.sin(angle) * ring]
}

/** A stable value in [-1, 1) from a paper id, so positions never change between renders. */
function idNoise(id: string, salt: number): number {
  let hash = 2166136261 ^ salt
  for (let index = 0; index < id.length; index++) {
    hash ^= id.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return ((hash >>> 0) / 2147483648) - 1
}

function relax(positions: Float64Array, links: readonly NetworkLink[]): void {
  const count = positions.length / 3
  const stride = Math.max(1, Math.ceil(count / REPULSION_PEERS))
  const cost = (count * count) / (2 * stride) + links.length
  const iterations = Math.max(MIN_ITERATIONS, Math.min(MAX_ITERATIONS, Math.floor(FORCE_BUDGET / Math.max(1, cost))))
  const force = new Float64Array(positions.length)
  for (let iteration = 0; iteration < iterations; iteration++) {
    force.fill(0)
    for (let a = 0; a < count; a++) {
      for (let b = a + stride; b < count; b += stride) {
        const dx = positions[a * 3]! - positions[b * 3]!
        const dy = positions[a * 3 + 1]! - positions[b * 3 + 1]!
        const dz = positions[a * 3 + 2]! - positions[b * 3 + 2]!
        const squared = Math.max(0.25, dx * dx + dy * dy + dz * dz)
        const push = (REPULSION * stride) / (squared * Math.sqrt(squared))
        force[a * 3]! += dx * push; force[a * 3 + 1]! += dy * push; force[a * 3 + 2]! += dz * push
        force[b * 3]! -= dx * push; force[b * 3 + 1]! -= dy * push; force[b * 3 + 2]! -= dz * push
      }
    }
    for (const { a, b, strength } of links) {
      const dx = positions[b * 3]! - positions[a * 3]!
      const dy = positions[b * 3 + 1]! - positions[a * 3 + 1]!
      const dz = positions[b * 3 + 2]! - positions[a * 3 + 2]!
      const length = Math.max(0.01, Math.hypot(dx, dy, dz))
      const pull = (SPRING * strength * (length - (REST_FAR - (REST_FAR - REST_NEAR) * strength))) / length
      force[a * 3]! += dx * pull; force[a * 3 + 1]! += dy * pull; force[a * 3 + 2]! += dz * pull
      force[b * 3]! -= dx * pull; force[b * 3 + 1]! -= dy * pull; force[b * 3 + 2]! -= dz * pull
    }
    const limit = MAX_STEP * (1 - iteration / iterations) + 0.05
    for (let node = 0; node < count; node++) {
      for (let axis = 0; axis < 3; axis++) force[node * 3 + axis]! -= positions[node * 3 + axis]! * GRAVITY
      const size = Math.hypot(force[node * 3]!, force[node * 3 + 1]!, force[node * 3 + 2]!)
      const scale = size > limit ? limit / size : 1
      for (let axis = 0; axis < 3; axis++) positions[node * 3 + axis]! += force[node * 3 + axis]! * scale
    }
  }
}

export function buildPaperNetwork(groups: readonly NetworkGroup[], relations: readonly NetworkRelation[] = []): PaperNetwork {
  const seen = new Set<string>()
  const clusters = groups
    .map((group) => ({ key: group.key, paperIds: group.paperIds.filter((id) => !seen.has(id) && Boolean(seen.add(id))) }))
    .filter((group) => group.paperIds.length > 0)
  const largest = Math.max(1, ...clusters.map((group) => CLUSTER_DENSITY * Math.cbrt(group.paperIds.length)))
  const orbit = clusters.length > 1 ? largest * 1.3 * Math.sqrt(clusters.length) : 0
  const ids: Array<{ id: string; group: number }> = []
  const seed: number[] = []
  clusters.forEach((cluster, group) => {
    const direction = sphereDirection(group, clusters.length)
    const radius = cluster.paperIds.length > 1 ? CLUSTER_DENSITY * Math.cbrt(cluster.paperIds.length) : 0
    cluster.paperIds.forEach((id, index) => {
      const ray = sphereDirection(index, cluster.paperIds.length)
      const distance = radius * Math.cbrt((index + 0.5) / cluster.paperIds.length)
      ids.push({ id, group })
      seed.push(
        direction[0] * orbit + ray[0] * distance + idNoise(id, 1) * JITTER,
        direction[1] * orbit + ray[1] * distance + idNoise(id, 2) * JITTER,
        direction[2] * orbit + ray[2] * distance + idNoise(id, 3) * JITTER
      )
    })
  })

  const position = new Map(ids.map((node, index) => [node.id, index]))
  const pairs = new Map<string, { a: number; b: number; weight: number }>()
  let strongest = 0
  for (const relation of relations) {
    const first = position.get(relation.a)
    const second = position.get(relation.b)
    if (first === undefined || second === undefined || first === second || !(relation.weight > 0)) continue
    const [a, b] = first < second ? [first, second] : [second, first]
    const key = `${a}:${b}`
    if (!pairs.has(key) || pairs.get(key)!.weight < relation.weight) pairs.set(key, { a, b, weight: relation.weight })
    strongest = Math.max(strongest, relation.weight)
  }
  const links = [...pairs.values()].sort((p, q) => p.a - q.a || p.b - q.b).map(({ a, b, weight }) => ({ a, b, strength: weight / strongest }))

  const positions = Float64Array.from(seed)
  if (ids.length > 1) relax(positions, links)
  const count = ids.length || 1
  const centroid = [0, 1, 2].map((axis) => ids.reduce((sum, _, index) => sum + positions[index * 3 + axis]!, 0) / count)
  let radius = 1
  const nodes = ids.map((node, index) => {
    const centered = [positions[index * 3]! - centroid[0]!, positions[index * 3 + 1]! - centroid[1]!, positions[index * 3 + 2]! - centroid[2]!] as const
    radius = Math.max(radius, Math.hypot(...centered))
    return { ...node, position: centered }
  })
  return { nodes, links, groupKeys: clusters.map((group) => group.key), radius }
}

export interface ProjectedNode {
  /** Index into the labels being placed. */
  index: number
  x: number
  y: number
  /** Distance from the camera; nearer papers keep their names first. */
  depth: number
  /** The node's radius on screen. */
  radius: number
  width: number
  height: number
  /** False when the node is behind the camera. */
  visible: boolean
  /** On the half of the network facing the viewer. */
  front: boolean
  /** Shown whatever the other rules say: a member of the selected group. */
  forced?: boolean
}

export interface PlacedLabel {
  index: number
  left: number
  top: number
  width: number
  height: number
}

/** Names on the facing side at one time; the rest appear as the network turns or zooms. */
export const NETWORK_FRONT_LABELS = 16
const LABEL_OFFSET = 6
const LABEL_GAP = 3
const LABEL_MARGIN = 6
const OCCLUSION_CELL = 48

/** Which nodes have their centre covered by a nearer node's disc. */
function coveredNodes(points: readonly ProjectedNode[]): Set<number> {
  const covered = new Set<number>()
  const cells = new Map<string, ProjectedNode[]>()
  for (const point of points.filter((item) => item.visible).sort((a, b) => a.depth - b.depth)) {
    const here = cells.get(`${Math.floor(point.x / OCCLUSION_CELL)}:${Math.floor(point.y / OCCLUSION_CELL)}`) ?? []
    if (here.some((nearer) => Math.hypot(nearer.x - point.x, nearer.y - point.y) < nearer.radius)) covered.add(point.index)
    for (let x = Math.floor((point.x - point.radius) / OCCLUSION_CELL); x <= Math.floor((point.x + point.radius) / OCCLUSION_CELL); x++) {
      for (let y = Math.floor((point.y - point.radius) / OCCLUSION_CELL); y <= Math.floor((point.y + point.radius) / OCCLUSION_CELL); y++) {
        const key = `${x}:${y}`
        cells.set(key, [...(cells.get(key) ?? []), point])
      }
    }
  }
  return covered
}

/**
 * A selected group shows every name. Otherwise only the facing side is named, never a node hidden
 * behind another, nearest first, and a name that fits beside its node on neither side is dropped.
 */
export function placeNetworkLabels(points: readonly ProjectedNode[], viewport: { width: number; height: number }): PlacedLabel[] {
  const placed: PlacedLabel[] = []
  const free = (left: number, top: number, width: number, height: number): boolean =>
    left >= LABEL_MARGIN && top >= LABEL_MARGIN && left + width <= viewport.width - LABEL_MARGIN && top + height <= viewport.height - LABEL_MARGIN &&
    placed.every((other) => left + width + LABEL_GAP <= other.left || other.left + other.width + LABEL_GAP <= left || top + height + LABEL_GAP <= other.top || other.top + other.height + LABEL_GAP <= top)
  // A name prefers a side where it does not lie across another paper's node.
  const clear = (self: ProjectedNode, left: number, top: number): boolean => points.every((other) => other === self || !other.visible ||
    other.x + other.radius < left || other.x - other.radius > left + self.width || other.y + other.radius < top || other.y - other.radius > top + self.height)
  const spots = (point: ProjectedNode): Array<[number, number]> => {
    const beside = point.y - point.height / 2
    return [[point.x + point.radius + LABEL_OFFSET, beside], [point.x - point.radius - LABEL_OFFSET - point.width, beside]]
  }
  const forced = points.filter((item) => item.visible && item.forced && item.width > 0).sort((a, b) => a.depth - b.depth)
  for (const point of forced) {
    const options = [...spots(point), [point.x - point.width / 2, point.y - point.radius - LABEL_OFFSET - point.height], [point.x - point.width / 2, point.y + point.radius + LABEL_OFFSET]] as Array<[number, number]>
    const open = options.filter(([left, top]) => free(left, top, point.width, point.height))
    const spot = open.find(([left, top]) => clear(point, left, top)) ?? open[0] ?? options[0]!
    placed.push({
      index: point.index, width: point.width, height: point.height,
      left: Math.min(viewport.width - LABEL_MARGIN - point.width, Math.max(LABEL_MARGIN, spot[0])),
      top: Math.min(viewport.height - LABEL_MARGIN - point.height, Math.max(LABEL_MARGIN, spot[1]))
    })
  }
  if (forced.length) return placed
  const covered = coveredNodes(points)
  for (const point of points.filter((item) => item.visible && item.front && item.width > 0 && !covered.has(item.index)).sort((a, b) => a.depth - b.depth)) {
    if (placed.length >= NETWORK_FRONT_LABELS) break
    const open = spots(point).filter(([left, top]) => free(left, top, point.width, point.height))
    const spot = open.find(([left, top]) => clear(point, left, top)) ?? open[0]
    if (spot) placed.push({ index: point.index, left: spot[0], top: spot[1], width: point.width, height: point.height })
  }
  return placed
}
