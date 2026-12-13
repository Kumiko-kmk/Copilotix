import React from 'react'
import type { FigureDisplayChoice } from '../contract/figureDisplay'
import type { ReaderFigureGroup } from '@features/document/core'

type Choices = Readonly<Record<string, FigureDisplayChoice>>
const EMPTY: Choices = Object.freeze({})
const cache = new Map<string, Choices>()
const loading = new Set<string>()
const listeners = new Set<() => void>()
const notify = (): void => { for (const listener of listeners) listener() }

/** The reader's remembered PDF-crop / parsed-panel choices for one paper (empty until loaded). */
export function useFigureDisplayChoices(documentId: string): Choices {
  const choices = React.useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => cache.get(documentId) ?? EMPTY
  )
  React.useEffect(() => {
    const api = window.copilotix?.figureDisplay
    if (!api || cache.has(documentId) || loading.has(documentId)) return
    loading.add(documentId)
    void api.get({ documentId })
      .then((result) => { cache.set(documentId, result.choices); notify() })
      .catch(() => undefined)
      .finally(() => loading.delete(documentId))
  }, [documentId])
  return choices
}

export async function setFigureDisplayChoice(documentId: string, figureId: string, choice: FigureDisplayChoice | null): Promise<void> {
  const result = await window.copilotix.figureDisplay.set({ documentId, figureId, choice })
  cache.set(documentId, result.choices)
  notify()
}

/** Conflicting geometry must not hide available original panels. */
export function automaticFigureDisplay(status: ReaderFigureGroup['status'], preferParsed = false): FigureDisplayChoice {
  return status === 'unsupported' || preferParsed ? 'parsed' : 'pdf'
}

/**
 * A saved choice overrides the automatic grouping, including a manually
 * requested crop for a figure without a caption. An unconfirmed group with
 * no usable parsed source can still display the original PDF region.
 */
export function applyFigureDisplay(groups: readonly ReaderFigureGroup[], documentId: string, choices: Choices): ReaderFigureGroup[] {
  return groups.map((group) => {
    const choice = choices[group.id] ?? null
    const display = { documentId, automatic: group.status, choice }
    const shown = choice ?? automaticFigureDisplay(group.status, group.preferParsed)
    if (shown === 'pdf' && group.status !== 'complete') return { ...group, status: 'complete', reason: choice ? '已选择以 PDF 原图显示' : '默认以 PDF 原图显示', display }
    if (shown === 'parsed' && group.status === 'complete') return { ...group, status: 'ambiguous', reason: '已选择以解析子图显示', display }
    return { ...group, display }
  })
}
