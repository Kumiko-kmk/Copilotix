import React from 'react'
import type { ReaderBlock } from '@features/document/core'
import { figureAssetName, markdownAssetSources, type ReaderFigureGroup } from '@features/document/core'
import { figureMosaic, type FigureMosaic } from '../readerFigureMosaic'
import { beginFigureHandoff } from './figureHandoff'
import type { FigureRenderState } from './ReaderFigureSnapshot'

/**
 * Figure groups of a Markdown view per block, their PDF crop states and the
 * side-by-side mosaics shown while a crop is missing (MarkdownPane).
 */
export function useMarkdownFigures(blocks: ReaderBlock[], figureGroups: ReaderFigureGroup[] | undefined, pdfUrl: string | undefined) {
  React.useLayoutEffect(() => pdfUrl ? beginFigureHandoff(pdfUrl) : undefined, [pdfUrl])
  // Per-block group lists keep their identity while their groups do, so memoized blocks stay put.
  const previousGroupsRef = React.useRef(new Map<number, ReaderFigureGroup[]>())
  const figureGroupByBlockIndex = React.useMemo(() => {
    const result = new Map<number, ReaderFigureGroup[]>()
    for (const group of figureGroups ?? []) {
      for (const index of group.memberBlockIndexes) result.set(index, [...(result.get(index) ?? []), group])
    }
    for (const [index, groups] of result) {
      const previous = previousGroupsRef.current.get(index)
      if (previous && previous.length === groups.length && previous.every((group, i) => group === groups[i])) result.set(index, previous)
    }
    previousGroupsRef.current = result
    return result
  }, [figureGroups])
  // Only invalidate the affected crop. A ready sibling does not fire a
  // second "ready" event when the user switches one figure to parsed panels.
  const versions = React.useMemo(() => new Map((figureGroups ?? []).map(group => [
    group.id, JSON.stringify([pdfUrl, group.pageIndex, group.pageSize, group.cropBox, group.status])
  ])), [figureGroups, pdfUrl])
  const figureRevision = React.useMemo(() => JSON.stringify([...versions]), [versions])
  const [figureStates, setFigureStates] = React.useState(new Map<string, { version: string; state: FigureRenderState }>())
  const reported = (state: FigureRenderState) => Array.from(figureStates)
    .filter(([id, entry]) => entry.version === versions.get(id) && entry.state === state).map(([id]) => id).sort().join('\0')
  const readyFigureKey = reported('ready')
  const readyFigureIds = React.useMemo(() => new Set(readyFigureKey ? readyFigureKey.split('\0') : []), [readyFigureKey])
  const failedFigureKey = reported('failed')
  // A figure without a PDF crop (unconfirmed, or its crop failed) keeps side-by-side panels
  // where the PDF puts them instead of one image per line (readerFigureMosaic.ts).
  const figureMosaics = React.useMemo(() => {
    const failed = new Set(failedFigureKey ? failedFigureKey.split('\0') : [])
    const groups = figureGroups ?? []
    const result = new Map<string, FigureMosaic>()
    const owners = new Map<string, ReaderFigureGroup | null>()
    for (const group of groups) for (const asset of group.assetSources) {
      const key = figureAssetName(asset)
      owners.set(key, owners.has(key) && owners.get(key) !== group ? null : group)
    }
    for (const group of groups) {
      if (pdfUrl && group.status === 'complete' && !failed.has(group.id)) continue
      // A panel claimed by two figures is shown once, in its own paragraph.
      if (group.assetSources.some(asset => !owners.get(figureAssetName(asset)))) continue
      const mosaic = figureMosaic(group, group.memberBlockIndexes.flatMap(index => markdownAssetSources(blocks[index]?.markdown ?? '')))
      if (mosaic) result.set(group.id, mosaic)
    }
    return result
  }, [figureGroups, blocks, failedFigureKey, pdfUrl])
  const minimapVisualRevision = React.useMemo(() => JSON.stringify([
    figureRevision, [...readyFigureIds], [...figureMosaics.keys()]
  ]), [figureRevision, readyFigureIds, figureMosaics])
  const figuresSettled = !pdfUrl || Array.from(figureGroupByBlockIndex.entries()).every(([index, groups]) => groups.every(group => {
    if (group.status !== 'complete' || group.ownerBlockIndex !== index || blocks[index]?.role !== 'content') return true
    const entry = figureStates.get(group.id)
    return entry && entry.version === versions.get(group.id) && entry.state !== 'pending'
  }))
  React.useEffect(() => {
    setFigureStates(previous => {
      if (Array.from(previous).every(([id, entry]) => versions.get(id) === entry.version)) return previous
      return new Map(Array.from(previous).filter(([id, entry]) => versions.get(id) === entry.version))
    })
  }, [versions])
  const setFigureState = React.useCallback((id: string, state: FigureRenderState) => {
    const version = versions.get(id)
    if (!version) return
    setFigureStates(previous => {
      const entry = previous.get(id)
      if (entry?.version === version && entry.state === state) return previous
      return new Map(previous).set(id, { version, state })
    })
  }, [versions])
  return { figureGroupByBlockIndex, figureStates, readyFigureIds, figureMosaics, minimapVisualRevision, figuresSettled, setFigureState }
}

/** Reorder units of a Markdown view: a figure moves as one block (its images, panels and caption paragraphs). */
export function useReorderUnits(blocks: ReaderBlock[], figureGroupByBlockIndex: ReadonlyMap<number, ReaderFigureGroup[]>) {
  const reorderUnitOf = React.useCallback((index: number): number[] | null => {
    if (blocks[index]?.role !== 'content') return null
    const unit = new Set([index])
    for (let changed = true; changed;) {
      changed = false
      for (const member of [...unit]) for (const group of figureGroupByBlockIndex.get(member) ?? []) {
        for (const next of [...group.memberBlockIndexes, group.captionBlockIndex]) {
          if (next >= 0 && !unit.has(next) && blocks[next]?.role === 'content') { unit.add(next); changed = true }
        }
      }
    }
    return [...unit].sort((a, b) => a - b)
  }, [figureGroupByBlockIndex, blocks])
  const contentIndexOf = React.useCallback((index: number) => blocks[index]?.role === 'content' ? blocks[index]!.contentIndex : undefined, [blocks])
  return { reorderUnitOf, contentIndexOf }
}
