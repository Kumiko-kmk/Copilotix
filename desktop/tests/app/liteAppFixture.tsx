import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ConfigProvider } from 'antd'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@features/settings/contract/defaultSettings'
import type { DocumentSummary } from '@features/library/contract/documentSchemas'
import type { AppSettings, SettingsUpdate } from '@features/settings/contract/settingsTypes'
import LiteApp from '../../src/app/renderer/LiteApp'

vi.mock('../../src/app/renderer/WindowControls', () => ({ default: () => null }))
vi.mock('../../src/features/library/renderer/NewParsePage', () => ({
  default: (props: { decoration?: unknown; onCreated(created: DocumentSummary[]): void }) => (
    <section aria-label="主页" data-minimal={String(!props.decoration)}>
      <button type="button" onClick={() => props.onCreated(app.imported)}>导入</button>
    </section>
  )
}))
vi.mock('../../src/features/reader/renderer/ReaderPage', async () => {
  const { useEffect } = await import('react')
  return { default: (props: Record<string, unknown> & { documentId: string; onOpenSettings(): void; onClose?(): void }) => {
    app.readerMounts.last = props
    useEffect(() => { app.readerMounts.count += 1 }, [])
    return <section aria-label="阅读页面" data-document={props.documentId}><button type="button" onClick={props.onOpenSettings}>阅读器内去设置</button>{props.onClose ? <button type="button" onClick={props.onClose}>关闭分屏</button> : null}</section>
  } }
})

export function summary(id: string, displayName: string, createdAt: string, workflow: Partial<DocumentSummary['workflow']> = {}): DocumentSummary {
  return { id, displayName, createdAt, updatedAt: createdAt, workflow: { status: 'completed', progress: 100, error: null, ...workflow } } as DocumentSummary
}

type Category = { name: string; ids: string[] }
export let app: ReturnType<typeof createFixture>
export const papers = [
  summary('older', 'Older paper.pdf', '2026-10-01T00:00:00.000Z'),
  summary('newer', 'Newer paper.pdf', '2026-10-02T00:00:00.000Z', { status: 'translating', progress: 50, translationProgress: { completedBlocks: 3, totalBlocks: 40 } } as Partial<DocumentSummary['workflow']>)
]

function createFixture() {
  let openDocument: (id: string) => void
  const desktop = {
    openDocumentWindow: vi.fn(async () => undefined),
    renameDocument: vi.fn(async () => undefined),
    deleteDocument: vi.fn(async () => undefined)
  }
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: vi.fn(() => ({ matches: false, addListener: vi.fn(), removeListener: vi.fn() })) })
  let settings: AppSettings = structuredClone(DEFAULT_SETTINGS)
  const saveSettings = vi.fn(async (update: SettingsUpdate) => {
    const { credentialMutations: _mutations, ...publicSettings } = update
    settings = { ...publicSettings, credentials: settings.credentials }
    return { settings, fieldErrors: {} }
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } } })
  client.setQueryData(['settings'], settings)
  client.setQueryData(['documents'], { revision: 0, documents: papers })
  const fixture = {
    client, desktop, saveSettings,
    readerMounts: { count: 0, last: {} as Record<string, unknown> },
    openDocument: (id: string) => openDocument(id),
    imported: [] as DocumentSummary[],
    initialDocument: null as string | null,
    categories: null as Category[] | null
  }
  Object.defineProperty(window, 'copilotix', { configurable: true, value: {
    getSettings: async () => settings, listDocuments: async () => papers,
    onDocumentsChanged: () => () => undefined,
    onOpenDocument: (listener: typeof openDocument) => { openDocument = listener; return () => undefined },
    getUsageAnalytics: async () => ({ days: [] }), saveSettings,
    initialDocument: async () => fixture.initialDocument,
    libraryCategories: async () => {
      const { categories } = fixture
      if (!categories) throw new Error('not classified')
      return {
        revision: '0123456789abcdef', next: null,
        categories: categories.map((category, index) => ({ id: `c-${index}`, name: category.name, named: 'terms', size: category.ids.length })),
        items: categories.flatMap((category, index) => category.ids.map((documentId, rank) => ({ documentId, category: index, rank })))
      }
    },
    ...desktop
  } })
  return fixture
}

beforeEach(() => {
  app = createFixture()
})
afterEach(() => { cleanup(); app.client.clear(); window.localStorage.clear(); vi.restoreAllMocks() })

export function renderApp(): void {
  render(<QueryClientProvider client={app.client}><ConfigProvider theme={{ token: { motion: false } }}><LiteApp /></ConfigProvider></QueryClientProvider>)
}
export const sidebar = () => within(screen.getByRole('navigation', { name: '论文导航' }))
export const paperButton = (name: RegExp) => sidebar().getByRole('button', { name })
