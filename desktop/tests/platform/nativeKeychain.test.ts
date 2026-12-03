import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'

const hostedMac = process.platform === 'darwin' && process.env.GITHUB_ACTIONS === 'true'
  && process.env.RUNNER_ENVIRONMENT === 'github-hosted' && process.env.RUNNER_OS === 'macOS'

it.skipIf(!hostedMac)('round-trips a disposable credential through Apple Keychain', async () => {
  const { NativeCredentialVault } = await import('../../src/platform/credentials/main/credentialVault')
  const vault = new NativeCredentialVault(`Copilotix-CI-${randomUUID()}`)
  const account = `api-key:${randomUUID()}` as const
  const value = randomUUID()
  try {
    expect(await vault.get(account)).toBeNull()
    await vault.set(account, value)
    expect(await vault.get(account)).toBe(value)
  } finally {
    await vault.delete(account)
  }
  expect(await vault.has(account)).toBe(false)
})
