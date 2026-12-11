import type { AppSettings } from './settingsTypes'
import type { ModelProvider } from '@platform/models/contract/models'
import { executableProviderOrder } from '@features/translation/contract/providerPolicy'

export interface ModelPlan { settings: AppSettings; order: ModelProvider[] }

/** A routing plan contains only enabled services. Legacy snapshots may lack per-key status. */
export function availableModelOrder(settings: AppSettings, now = Date.now()): ModelProvider[] {
  return executableProviderOrder(settings.translationProviderOrder, settings.enabledTranslationProviders, settings.credentials)
    .filter(provider => {
      const connections = settings.modelConnections?.filter(connection => connection.provider === provider)
      if (provider === 'codex') return !settings.codexUnavailable && (!connections?.length || connections.some(connection => connection.enabled))
      if (!settings.keyStatuses || !connections) return true
      return connections.some(connection => {
        const key = settings.keyStatuses?.[connection.connectionId]
        return connection.enabled && key?.state === 'valid' && key.health !== 'rejected' &&
          (key.health !== 'cooldown' || (key.retryAt ?? Infinity) <= now)
      })
    })
}
