import { availableModelOrder, type ModelPlan } from '../contract/modelRouting'
import type { AppSettings } from '../contract/settingsTypes'
import { configureModelConnections, sharedModelRuntime } from '@platform/models/runtime/modelRuntime'
import { runtimeHealth } from './modelKeys'

/** Main's shared model configuration. The snapshot contains no API keys. */
export class ModelManager {
  private current?: Promise<AppSettings>
  /** Uses the saved local login status. An unseen installation can be tried on demand. */
  codexAvailable?: (settings: AppSettings) => Promise<boolean>
  constructor(private readonly load: () => Promise<AppSettings>) {}

  refresh() {
    const read = this.load().then(settings => {
      if (this.current === read) configureModelConnections(settings.modelConnections)
      return settings
    })
    this.current = read
    void read.catch(() => { if (this.current === read) this.current = undefined })
    return this.get()
  }

  async get(): Promise<ModelPlan> {
    for (;;) {
      const snapshot = this.current
      if (!snapshot) return this.refresh()
      const saved = await snapshot
      if (snapshot !== this.current) continue
      // Cooldown and credential rejection can change between settings saves.
      const keyStatuses = Object.fromEntries(Object.entries(saved.keyStatuses ?? {}).map(([id, value]) => {
        const { health: _health, retryAt: _retryAt, ...validation } = value
        return [id, { ...validation, ...runtimeHealth(sharedModelRuntime.health(id), Date.now()) }]
      }))
      const codexEnabled = saved.enabledTranslationProviders.includes('codex')
      const codexUnavailable = codexEnabled && (Boolean(runtimeHealth(sharedModelRuntime.health('codex:default'), Date.now()).health) ||
        Boolean(this.codexAvailable && !await this.codexAvailable(saved)))
      const settings = { ...saved, keyStatuses, ...(codexUnavailable ? { codexUnavailable } : {}) }
      if (snapshot === this.current) return { settings, order: availableModelOrder(settings) }
    }
  }
}
