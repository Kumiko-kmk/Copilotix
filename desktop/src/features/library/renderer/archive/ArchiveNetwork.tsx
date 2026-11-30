import React from 'react'
import { archiveTitle } from '../../core/paperProfile'
import { buildPaperNetwork, placeNetworkLabels, type NetworkRelation, type PlacedLabel, type ProjectedNode } from '../../core/paperNetwork'
import { PaperNetworkScene, type NetworkPalette } from './PaperNetworkScene'
import type { ArchiveShelf } from './archiveShelves'
import './ArchiveNetwork.css'

interface Props {
  shelves: readonly ArchiveShelf[]
  /** Pairwise content relatedness from the library's categories. */
  relations: readonly NetworkRelation[]
  /** Changes with the relatedness data; the layout is rebuilt only then. */
  revision: string
  /** Translated titles from the archive catalog, when known. */
  translatedTitle(paperId: string): string | undefined
  onPick(paperId: string): void
  onClose(): void
  /** The network retracts before the camera descends. */
  closing?: boolean
}

const KEY_ZOOM = 0.88

function readPalette(element: HTMLElement): NetworkPalette {
  const style = getComputedStyle(element)
  const token = (name: string, fallback: string): string => style.getPropertyValue(name).trim() || fallback
  return {
    node: token('--archive-network-node', '#8d7c67'),
    accent: token('--archive-accent', '#5b58d6'),
    ink: token('--ink', '#2f2a24'),
    surface: token('--surface', '#f7f2e8')
  }
}

/** Whole-library web: drag to rotate, wheel to zoom, a click opens the paper in the archive. */
export default function ArchiveNetwork(props: Props): React.JSX.Element {
  const hostRef = React.useRef<HTMLDivElement>(null)
  const sceneRef = React.useRef<PaperNetworkScene | null>(null)
  const labelsRef = React.useRef<Array<HTMLButtonElement | null>>([])
  const sizesRef = React.useRef<Array<{ width: number; height: number }>>([])
  const placedRef = React.useRef<PlacedLabel[]>([])
  const forcedRef = React.useRef<ReadonlySet<number> | null>(null)
  const [failed, setFailed] = React.useState(false)
  const [selectedGroup, setSelectedGroup] = React.useState<string | null>(null)
  const shape = props.shelves.map((shelf) => `${shelf.key}:${shelf.papers.map((paper) => paper.id).join(',')}`).join('|')
  const network = React.useMemo(() => buildPaperNetwork(props.shelves.map((shelf) => ({ key: shelf.key, paperIds: shelf.papers.map((paper) => paper.id) })), props.relations),
    // The shelves are rebuilt on every progress update; only membership and relatedness reshape the web.
    [shape, props.revision])
  const networkRef = React.useRef(network)
  networkRef.current = network
  const papers = React.useMemo(() => new Map(props.shelves.flatMap((shelf) => shelf.papers).map((paper) => [paper.id, paper])), [props.shelves])
  const pickRef = React.useRef(props.onPick)
  pickRef.current = props.onPick

  React.useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const paperAt = (x: number, y: number): number | null => {
      const label = placedRef.current.find((item) => x >= item.left && x <= item.left + item.width && y >= item.top && y <= item.top + item.height)
      return label ? label.index : sceneRef.current?.nodeAt(x, y) ?? null
    }
    let scene: PaperNetworkScene
    try {
      scene = new PaperNetworkScene(host, readPalette(host), {
        onFrame: (points) => {
          const forced = forcedRef.current
          const sized: ProjectedNode[] = points.map(({ scale, ...point }) => {
            const size = sizesRef.current[point.index] ?? { width: 0, height: 0 }
            return { ...point, width: size.width * scale, height: size.height * scale, forced: forced?.has(point.index) ?? false }
          })
          const placed = placeNetworkLabels(sized, { width: host.clientWidth, height: host.clientHeight })
          placedRef.current = placed
          const shown = new Map(placed.map((label) => [label.index, label]))
          const depths = points.filter((point) => point.visible).map((point) => point.depth)
          const near = Math.min(...depths)
          const span = Math.max(1, Math.max(...depths) - near)
          labelsRef.current.forEach((element, index) => {
            if (!element) return
            const label = shown.get(index)
            const point = points[index]
            if (!label || !point) { element.style.visibility = 'hidden'; return }
            element.style.visibility = 'visible'
            element.style.transform = `translate3d(${label.left.toFixed(1)}px, ${label.top.toFixed(1)}px, 0) scale(${point.scale.toFixed(3)})`
            // Farther papers recede with the fog, but a selected group stays fully legible.
            element.style.opacity = forced?.has(index) ? '1' : (1 - 0.5 * ((point.depth - near) / span)).toFixed(2)
          })
        },
        onClick: (x, y) => {
          const index = paperAt(x, y)
          const node = index === null ? undefined : networkRef.current.nodes[index]
          if (node) pickRef.current(node.id)
          else setSelectedGroup(null)
        },
        onHover: (x, y) => {
          const index = paperAt(x, y)
          scene.setHovered(index)
          host.style.cursor = index === null ? 'grab' : 'pointer'
        },
        onContextLost: () => setFailed(true)
      })
    } catch {
      setFailed(true)
      return
    }
    sceneRef.current = scene
    host.focus({ preventScroll: true })
    return () => {
      sceneRef.current = null
      scene.dispose()
    }
  }, [])

  const titles = network.nodes.map((node) => {
    const paper = papers.get(node.id)
    return props.translatedTitle(node.id) || (paper ? archiveTitle(paper.displayName) : '')
  })
  const titleKey = titles.join('\n')
  // Labels are measured once per text; the frame loop then only moves them.
  React.useLayoutEffect(() => {
    sizesRef.current = labelsRef.current.slice(0, network.nodes.length).map((element) => ({ width: element?.offsetWidth ?? 0, height: element?.offsetHeight ?? 0 }))
    sceneRef.current?.invalidate()
  }, [network, titleKey])
  React.useEffect(() => {
    sceneRef.current?.setNetwork(network)
  }, [network, failed])

  const activeGroup = selectedGroup !== null && network.groupKeys.includes(selectedGroup) ? network.groupKeys.indexOf(selectedGroup) : null
  React.useEffect(() => {
    const members = activeGroup === null ? null : new Set(network.nodes.flatMap((node, index) => node.group === activeGroup ? [index] : []))
    forcedRef.current = members
    sceneRef.current?.setHighlight(members)
  }, [activeGroup, network])

  const onKeyDown = (event: React.KeyboardEvent): void => {
    const scene = sceneRef.current
    if (!scene) return
    const turn = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
    if (turn) scene.rotateStep(turn[0]!, turn[1]!)
    else if (event.key === '+' || event.key === '=') scene.zoomBy(KEY_ZOOM)
    else if (event.key === '-') scene.zoomBy(1 / KEY_ZOOM)
    else return
    event.preventDefault()
  }

  const groups = props.shelves.filter((shelf) => network.groupKeys.includes(shelf.key))
  return (
    <div className={`archive-network${props.closing ? ' closing' : ''}`} role="dialog" aria-label="论文网络" onKeyDown={onKeyDown}>
      <div className="archive-network-head">
        <span className="paper-archive-eyebrow">LIBRARY NETWORK</span>
        <strong>论文网络</strong>
        <span>{network.nodes.length} 篇</span>
      </div>
      <div ref={hostRef} className="archive-network-stage" tabIndex={0} role="application" aria-label="论文网络，方向键旋转，加减键缩放" />
      <div className="archive-network-labels">
        {network.nodes.map((node, index) => (
          <button key={node.id} type="button" ref={(element) => { labelsRef.current[index] = element }} className="archive-network-label" data-paper-id={node.id} onClick={() => props.onPick(node.id)}>
            {titles[index]}
          </button>
        ))}
      </div>
      {failed ? <p className="archive-network-error" role="alert">当前环境无法显示三维网络，请返回文库浏览论文。</p> : null}
      <div className="archive-network-groups" role="group" aria-label="按分组高亮">
        {groups.map((shelf) => (
          <button key={shelf.key} type="button" aria-pressed={selectedGroup === shelf.key} onClick={() => setSelectedGroup((current) => current === shelf.key ? null : shelf.key)}>
            {shelf.label}<small>{shelf.papers.length}</small>
          </button>
        ))}
      </div>
    </div>
  )
}
