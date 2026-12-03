import { mkdtemp, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, createTargets, Platform } from 'electron-builder'
import { collectThirdPartyLicenses } from './collect-third-party-licenses.mjs'
import { applyDesktopFuses } from './electron-fuses.mjs'

if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Requires native macOS ARM64')
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(await readFile(join(desktop, 'package.json'), 'utf8'))
// Resolve the optional native package from its parent, not from pnpm's top-level links.
const requireFromDesktop = createRequire(join(desktop, 'package.json'))
const requireFromKeyring = createRequire(requireFromDesktop.resolve('@napi-rs/keyring'))
const keyringPackage = '@napi-rs/keyring-darwin-arm64'
const keyringBinary = 'keyring.darwin-arm64.node'
const keyringDir = dirname(requireFromKeyring.resolve(`${keyringPackage}/package.json`))
const keyringDestination = `node_modules/${keyringPackage}`
const inventory = await collectThirdPartyLicenses()
if (!inventory.packageCount) throw new Error('Missing dependency licenses')

const output = await mkdtemp(join(desktop, 'dist-macos-'))
await build({
  projectDir: desktop,
  targets: createTargets([Platform.MAC], 'dir', 'arm64'),
  publish: 'never',
  config: {
    directories: { output },
    // Include this runtime dependency even if the automatic module collector omits it.
    files: [
      ...manifest.build.files,
      `!${keyringDestination}/**`,
      { from: keyringDir, to: keyringDestination, filter: ['package.json', keyringBinary] }
    ],
    asarUnpack: [...manifest.build.asarUnpack, `**/${keyringBinary}`],
    mac: { identity: '-', icon: 'resources/icon.png', category: 'public.app-category.education' },
    afterPack: async context => {
      await applyDesktopFuses(join(context.appOutDir, 'Copilotix.app'))
    }
  }
})
const { verifyMacDistribution } = await import('./verify-macos.mjs')
await verifyMacDistribution(output, manifest)
