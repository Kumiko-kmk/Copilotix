import { describe, expect, it } from 'vitest'
import { buildPaperNetwork, NETWORK_FRONT_LABELS, placeNetworkLabels, type NetworkRelation, type ProjectedNode } from '../../../src/features/library/core/paperNetwork'

const ids = (prefix: string, count: number): string[] => Array.from({ length: count }, (_, index) => `${prefix}-${index}`)
const distance = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!)

function relateAll(paperIds: readonly string[], weight: (a: string, b: string) => number): NetworkRelation[] {
  return paperIds.flatMap((a, index) => paperIds.slice(index + 1).map((b) => ({ a, b, weight: weight(a, b) })))
}

describe('paper network layout', () => {
  const groups = [{ key: 'a', paperIds: ids('a', 12) }, { key: 'b', paperIds: ids('b', 7) }, { key: 'c', paperIds: ids('c', 1) }]
  const all = groups.flatMap((group) => group.paperIds)
  const related = relateAll(all, (a, b) => (a[0] === b[0] ? 0.5 : 0.04))

  it('has one equal node per paper and one link per related pair, scaled to the strongest pair', () => {
    const network = buildPaperNetwork(groups, related)
    expect(network.nodes.map((node) => node.id).sort()).toEqual([...all].sort())
    expect(network.groupKeys).toEqual(['a', 'b', 'c'])
    expect(network.links).toHaveLength((all.length * (all.length - 1)) / 2)
    expect(Math.max(...network.links.map((link) => link.strength))).toBe(1)
    expect(network.nodes.flatMap((node) => [...node.position]).every(Number.isFinite)).toBe(true)
    expect(network.nodes.some((node) => 'hub' in node)).toBe(false)
  })

  it('keeps the strongest relation once, ignoring unknown papers and empty ties', () => {
    const network = buildPaperNetwork([{ key: 'a', paperIds: ['x', 'y', 'z'] }], [
      { a: 'x', b: 'y', weight: 0.2 }, { a: 'y', b: 'x', weight: 0.4 }, { a: 'x', b: 'ghost', weight: 0.9 }, { a: 'y', b: 'z', weight: 0 }
    ])
    expect(network.links).toEqual([{ a: 0, b: 1, strength: 1 }])
  })

  it('places strongly related papers nearer than weakly related ones', () => {
    const network = buildPaperNetwork([{ key: 'all', paperIds: all }], related)
    const position = new Map(network.nodes.map((node) => [node.id, node.position]))
    const mean = (pairs: NetworkRelation[]): number => pairs.reduce((sum, pair) => sum + distance(position.get(pair.a)!, position.get(pair.b)!), 0) / pairs.length
    expect(mean(related.filter((pair) => pair.weight > 0.1))).toBeLessThan(mean(related.filter((pair) => pair.weight < 0.1)) * 0.7)
  })

  it('is deterministic, centred, and keeps a paper listed twice as one node', () => {
    const first = buildPaperNetwork(groups, related)
    expect(buildPaperNetwork(groups, related)).toEqual(first)
    const mean = [0, 1, 2].map((axis) => first.nodes.reduce((sum, node) => sum + node.position[axis]!, 0) / first.nodes.length)
    expect(Math.hypot(...mean)).toBeLessThan(1e-6)
    expect(first.nodes.every((node) => distance(node.position, [0, 0, 0]) <= first.radius + 1e-9)).toBe(true)
    expect(buildPaperNetwork([{ key: 'a', paperIds: ['x', 'y'] }, { key: 'b', paperIds: ['x'] }]).nodes.map((node) => node.id)).toEqual(['x', 'y'])
  })

  it('handles an empty library, a lone paper, and papers with no relatedness yet', () => {
    expect(buildPaperNetwork([]).nodes).toEqual([])
    const lone = buildPaperNetwork([{ key: 'a', paperIds: ['only'] }])
    expect(lone.nodes[0]).toMatchObject({ id: 'only', position: [0, 0, 0] })
    expect(lone.links).toEqual([])
    const unlinked = buildPaperNetwork([{ key: 'a', paperIds: ids('a', 6) }])
    expect(unlinked.links).toEqual([])
    expect(new Set(unlinked.nodes.map((node) => node.position.join())).size).toBe(6)
  })

  it('keeps layout time bounded on a very large library', () => {
    const paperIds = ids('p', 2000)
    const relations = paperIds.flatMap((a, index) => Array.from({ length: 32 }, (_, step) => ({ a, b: paperIds[(index + step + 1) % 2000]!, weight: 0.1 + step / 100 })))
    const started = performance.now()
    const network = buildPaperNetwork([{ key: 'all', paperIds }], relations)
    expect(network.nodes).toHaveLength(2000)
    expect(performance.now() - started).toBeLessThan(3000)
  })
})

describe('paper network names', () => {
  const viewport = { width: 800, height: 500 }
  const point = (index: number, x: number, y: number, depth = 10): ProjectedNode => ({ index, x, y, depth, radius: 5, width: 120, height: 18, visible: true, front: true })

  it('names only the facing side, never a node behind the camera', () => {
    expect(placeNetworkLabels([{ ...point(0, 300, 200), front: false }, { ...point(1, 400, 300), visible: false }], viewport)).toEqual([])
  })

  it('hides the name of a node covered by a nearer node, but not of one beside it', () => {
    const near = { ...point(0, 300, 200, 5), radius: 30 }
    expect(placeNetworkLabels([near, point(1, 310, 205, 20)], viewport).map((label) => label.index)).toEqual([0])
    expect(placeNetworkLabels([near, point(1, 300, 300, 20)], viewport).map((label) => label.index)).toEqual([0, 1])
  })

  it('gives crowded space to the nearest paper, tries the left side, then drops a name', () => {
    const beside = placeNetworkLabels([point(0, 300, 220, 50), point(1, 300, 200, 10), point(2, 300, 210, 90)], viewport)
    expect(beside.map((label) => label.index)).toEqual([1, 0])
    expect(beside[1]!.left + beside[1]!.width).toBeLessThan(300)
  })

  it('starts a name just outside a node drawn large by the zoom, and flips at the right edge', () => {
    expect(placeNetworkLabels([{ ...point(0, 300, 200), radius: 40 }], viewport)[0]!.left).toBe(346)
    expect(placeNetworkLabels([point(0, 780, 100)], viewport)[0]!.left).toBeLessThan(780)
  })

  it('shows only some names on a dense facing side, without overlap', () => {
    const points = Array.from({ length: 300 }, (_, index) => ({ ...point(index, (index * 37) % 3800, (index * 53) % 3800, index), width: 20, height: 8, radius: 1 }))
    const placed = placeNetworkLabels(points, { width: 4000, height: 4000 })
    expect(placed).toHaveLength(NETWORK_FRONT_LABELS)
    for (const [position, a] of placed.entries()) for (const b of placed.slice(position + 1)) {
      expect(a.left + a.width <= b.left || b.left + b.width <= a.left || a.top + a.height <= b.top || b.top + b.height <= a.top).toBe(true)
    }
  })

  it('shows every member of a selected group, even behind or covered, and no other names', () => {
    const members = Array.from({ length: 30 }, (_, index) => ({ ...point(index, 300 + index, 200, index), front: index % 2 === 0, forced: true }))
    const placed = placeNetworkLabels([...members, point(99, 600, 400, 1)], viewport)
    expect(placed.map((label) => label.index).sort((a, b) => a - b)).toEqual(members.map((member) => member.index))
    expect(placed.every((label) => label.left >= 0 && label.left + label.width <= viewport.width && label.top >= 0)).toBe(true)
  })
})
