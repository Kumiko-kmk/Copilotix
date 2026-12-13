import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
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
const electronRoot = dirname(requireFromDesktop.resolve('electron/package.json'))
const electronDist = join(electronRoot, 'dist')
const pinned = manifest.devDependencies.electron
if (requireFromDesktop('electron/package.json').version !== pinned ||
    (await readFile(join(electronDist, 'version'), 'utf8')).trim() !== pinned) {
  throw new Error('Install the pinned Electron distribution for macOS arm64 before packaging')
}
const requireFromKeyring = createRequire(requireFromDesktop.resolve('@napi-rs/keyring'))
const keyringPackage = '@napi-rs/keyring-darwin-arm64'
const keyringBinary = 'keyring.darwin-arm64.node'
const keyringDir = dirname(requireFromKeyring.resolve(`${keyringPackage}/package.json`))
const keyringRoot = dirname(requireFromDesktop.resolve('@napi-rs/keyring'))
const katexRoot = dirname(dirname(requireFromDesktop.resolve('katex')))
const keyringDestination = `node_modules/${keyringPackage}`
const inventory = await collectThirdPartyLicenses()
if (!inventory.packageCount) throw new Error('Missing dependency licenses')

const output = await mkdtemp(join(desktop, 'dist-macos-'))
// Generate Apple's full 1x/2x icon set from the same high-resolution artwork.
// The standard developer tools keep packaging independent of icon CLI downloads.
const run = promisify(execFile)
const iconset = join(output, 'Copilotix.iconset')
const icon = join(output, 'Copilotix.icns')
await mkdir(iconset)
try {
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const name = 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png'
      await run('/usr/bin/sips', ['--resampleWidth', String(size * scale), join(desktop, 'resources/icon.png'), '--out', join(iconset, name)])
    }
  }
  await run('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', icon])
} finally {
  await rm(iconset, { recursive: true, force: true })
}
await build({
  projectDir: desktop,
  targets: createTargets([Platform.MAC], 'dir', 'arm64'),
  publish: 'never',
  config: {
    directories: { output },
    electronDist,
    // Main bundles the ZIP implementations and parse5. Renderer owns KaTeX
    // fonts and styles. Utility needs only the supported Node entry point.
    // Keep native resolution explicit under pnpm's isolated linker.
    files: [
      ...manifest.build.files,
      '!node_modules/**',
      { from: keyringRoot, to: 'node_modules/@napi-rs/keyring', filter: ['package.json', 'index.js', 'LICENSE'] },
      { from: katexRoot, to: 'node_modules/katex', filter: ['package.json', 'dist/katex.js', 'LICENSE'] },
      { from: keyringDir, to: keyringDestination, filter: ['package.json', keyringBinary] }
    ],
    // File-set filters match physical pnpm paths, including the nested store.
    asarUnpack: [...manifest.build.asarUnpack, '**/node_modules/katex/**', '**/node_modules/@napi-rs/keyring*/**', `**/${keyringBinary}`],
    mac: { identity: '-', icon, category: 'public.app-category.education' },
    afterPack: async context => {
      const app = join(context.appOutDir, 'Copilotix.app')
      // A local electronDist can retain the development launcher next to app.asar.
      await rm(join(app, 'Contents/Resources/default_app.asar'), { force: true })
      await applyDesktopFuses(app)
    }
  }
})
const { verifyMacDistribution } = await import('./verify-macos.mjs')
await verifyMacDistribution(output, manifest)
