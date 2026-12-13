import React from 'react'
import type { ArchivePaper } from './archiveShelves'
import type { ArchiveCoverService } from './archiveCoverService'

/** Only visual PDF inputs are independent of the translation/brief. */
export function canPreparePdf(paper: ArchivePaper): boolean {
  return Boolean(paper.contentVersions?.body && paper.sourceHash && /\.pdf$/iu.test(paper.originalName) &&
    (paper.workflow.status === 'translating' || paper.workflow.status === 'completed'))
}

/** A single bounded queue follows an import into the library, so a tab
 * change does not interrupt a half-written set of crops. Never generate
 * insights or request a provider here. Markdown covers need the translation. */
export function useImportCovers(view: string, recent: readonly string[], documents: readonly ArchivePaper[]) {
  const slot = React.useRef<ArchiveCoverService | null>(null)
  React.useEffect(() => {
    if (view !== 'new') return
    return window.copilotix?.figureInsight?.onChanged(({ documentId, state }) => {
      if (state.status === 'ready') slot.current?.invalidate(documentId)
    })
  }, [view])
  React.useEffect(() => () => { slot.current?.dispose(); slot.current = null }, [])
  React.useEffect(() => {
    if (view === 'library') return // the mounted library owns priorities
    const active = new Set(recent)
    const papers = view === 'new' ? documents.filter(paper => active.has(paper.id) && canPreparePdf(paper)) : []
    if (!papers.length) {
      slot.current?.dispose()
      slot.current = null
      return
    }
    let live = true
    void import('./archiveCoverService').then(({ ArchiveCoverService }) => {
      if (!live) return
      const service = slot.current ??= new ArchiveCoverService()
      service.sync(papers, new Set(papers.map(paper => paper.id)))
    }).catch(() => { /* The library retries the local cover on demand. */ })
    return () => { live = false }
  }, [view, recent, documents])
  return slot
}
