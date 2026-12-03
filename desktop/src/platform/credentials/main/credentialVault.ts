import { Entry, findCredentials } from '@napi-rs/keyring'
import { createHash } from 'node:crypto'

/** Native keyring service name; changing it would orphan every stored key. */
export const CREDENTIAL_SERVICE = 'Copilotix-Translation'

/** Test workspaces must never read or overwrite the user's native credentials. */
export function credentialServiceForRuntime(options: {
  /** A separately installed edition keeps its keys under its own service name. */
  service?: string
  isPackaged: boolean
  nodeEnv?: string
  e2eUserData?: string
}): string {
  const service = options.service ?? CREDENTIAL_SERVICE
  if (options.isPackaged || options.nodeEnv !== 'test' || !options.e2eUserData) return service
  return `${service}-e2e-${createHash('sha256').update(options.e2eUserData).digest('hex')}`
}

export type CredentialAccount =
  | 'parser-token'
  | 'qwen-api-key'
  | 'deepseek-api-key'
  | 'parser-token-validation'
  | 'qwen-api-key-validation'
  | 'deepseek-api-key-validation'
  /** Extra model keys added in the API key manager, named by their connection's UUID. */
  | `api-key:${string}`

export interface CredentialVault {
  get(account: CredentialAccount): Promise<string | null>
  set(account: CredentialAccount, value: string): Promise<void>
  delete(account: CredentialAccount): Promise<void>
  has(account: CredentialAccount): Promise<boolean>
}

export class NativeCredentialVault implements CredentialVault {
  constructor(private readonly service = CREDENTIAL_SERVICE) {}

  async get(account: CredentialAccount): Promise<string | null> {
    // @napi-rs/keyring returns null for an absent entry. Access failures must propagate.
    return new Entry(this.service, account).getPassword()
  }

  async set(account: CredentialAccount, value: string): Promise<void> {
    const normalized = value.trim()
    if (!normalized) {
      await this.delete(account)
      return
    }
    new Entry(this.service, account).setPassword(normalized)
  }

  async delete(account: CredentialAccount): Promise<void> {
    try {
      new Entry(this.service, account).deletePassword()
    } catch (error) {
      // The native binding reports a missing item as NoEntry. That case is
      // intentionally idempotent; other failures (for example an unavailable
      // Windows credential manager) must reach SettingsService so a migration
      // or per-field save is not falsely reported as complete.
      const message = error instanceof Error ? error.message : String(error)
      const code = error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code ?? '')
        : ''
      if (code === 'ENOENT' || code === 'NotFound' || code === 'NO_ENTRY' || /(?:no.?entry|not found|no such credential|does not exist)/iu.test(message)) return
      throw error
    }
  }

  async has(account: CredentialAccount): Promise<boolean> {
    return (await this.get(account)) !== null
  }

  /** Every account stored under this service, so uninstall also removes keys added later. */
  async accounts(): Promise<string[]> {
    try {
      return findCredentials(this.service).map(credential => credential.account)
    } catch {
      return []
    }
  }
}

export { NativeCredentialVault as WindowsCredentialVault }
