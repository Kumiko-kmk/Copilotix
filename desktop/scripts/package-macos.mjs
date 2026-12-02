import { mkdtemp, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, createTargets, Platform } from 'electron-builder'
import { collectThirdPartyLicenses } from './collect-third-party-licenses.mjs'
import { applyDesktopFuses } from './electron-fuses.mjs'

if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Requires native macOS ARM64')
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(await readFile(join(desktop, 'package.json'), 'utf8'))
const inventory = await collectThirdPartyLicenses()
if (!inventory.packageCount) throw new Error('Missing dependency licenses')

const output = await mkdtemp(join(desktop, 'dist-macos-'))
await build({
  projectDir: desktop,
  targets: createTargets([Platform.MAC], 'dir', 'arm64'),
  publish: 'never',
  config: {
    directories: { output },
    asarUnpack: [...manifest.build.asarUnpack, 'node_modules/@napi-rs/keyring-darwin-arm64/**'],
    mac: { identity: '-', icon: 'resources/icon.png', category: 'public.app-category.education' },
    afterPack: async context => {
      await applyDesktopFuses(join(context.appOutDir, 'Copilotix.app'))
    }
  }
})
const { verifyMacDistribution } = await import('./verify-macos.mjs')
await verifyMacDistribution(output, manifest)
