import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { PACKAGED_SMOKE_ARG, validatePackagedSmokeOutput } from '../src/app/contract/packagedSmoke.mjs'
import { createE2EWorkspace, launchElectron } from './helpers'
import { MAX_PDF_PAGES } from '../src/features/library/contract/pdfLimits'

const desktopPackage = JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf8')) as {
  version: string
  devDependencies: { electron: string }
}

test('starts source navigation and PDF import controls', async () => {
  const workspace = await createE2EWorkspace()
  const app = await launchElectron({ args: [join(__dirname, '../out/main/index.js')], env: workspace.env })
  try {
    const window = await app.firstWindow()
    await expect(window.locator('.tutorial-page')).toBeVisible()
    const settings = await window.evaluate(() => window.copilotix.getSettings())
    expect(['missing', 'unknown', 'valid', 'invalid']).toContain(settings.credentials.parser.state)
    expect(settings).not.toHaveProperty('hasParserToken')
    expect(settings).not.toHaveProperty('qwenHasApiKey')
    expect(settings).not.toHaveProperty('deepseekHasApiKey')
    const navigationTrigger = window.locator('[data-edge-dock="top"] .edge-dock-trigger')
    await navigationTrigger.focus()
    await expect(navigationTrigger).toHaveAttribute('aria-expanded', 'true')
    const newParse = window.locator('.top-navigation-item').filter({ hasText: '新解析' })
    await expect(newParse).toBeVisible()
    await newParse.focus()
    await newParse.press('Enter')
    const controls = window.getByRole('group', { name: '窗口控制' })
    if (process.platform === 'darwin') await expect(controls).toHaveCount(0)
    else await expect(controls).toBeVisible()
    await window.locator('[data-edge-dock="top"]').hover()
    await expect(window.getByRole('button', { name: '文库' })).toBeVisible()
    await expect(window.getByText('拖入文档')).toBeVisible()
    await expect(window.getByText(`当前支持 PDF，单篇最多 ${MAX_PDF_PAGES} 页`)).toBeVisible()
    await expect(window.getByRole('button', { name: '选择文档' })).toBeEnabled()
    const uploadEntry = window.getByTestId('pdf-upload-entry')
    await expect(uploadEntry).toBeVisible()
    await window.getByRole('button', { name: '设置' }).click()
    await expect(window.locator('.settings-page')).toBeVisible()
  } finally {
    await app.close()
    await workspace.cleanup()
  }
})

test('supports the primary window controls', async () => {
  const workspace = await createE2EWorkspace()
  const app = await launchElectron({ args: [join(__dirname, '../out/main/index.js')], env: workspace.env })
  try {
    const window = await app.firstWindow()
    if (process.platform === 'darwin') {
      // AppKit owns the title bar and exposes close through the application menu.
      await expect(window.locator('[data-window-control]')).toHaveCount(0)
      const native = await app.browserWindow(window)
      await expect.poll(() => native.evaluate(win => win.isVisible())).toBe(true)
      expect(await native.evaluate(win => win.isMaximizable() && win.isMinimizable() && win.isClosable())).toBe(true)
      await native.evaluate(win => win.close())
      await expect.poll(() => native.evaluate(win => !win.isDestroyed() && !win.isVisible())).toBe(true)
      await app.evaluate(({ app: electronApp }) => { electronApp.emit('activate') })
      await expect.poll(() => native.evaluate(win => win.isVisible())).toBe(true)
      return
    }
    await window.locator('[data-window-control="toggle-maximize"]').click()
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isMaximized())).toBe(true)
    await expect(window.locator('[data-window-control="toggle-maximize"]')).toHaveAttribute('aria-label', '还原窗口')

    await window.locator('[data-window-control="toggle-maximize"]').click()
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isMaximized())).toBe(false)

    await window.locator('[data-window-control="minimize"]').click()
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isMinimized())).toBe(true)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.restore())

    await window.locator('[data-window-control="close"]').click()
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())).toBe(false)
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.show()
      BrowserWindow.getAllWindows()[0]?.focus()
    })
  } finally {
    await app.close()
    await workspace.cleanup()
  }
})

test('starts the hardened packaged Windows core without a Node inspector', async () => {
  test.skip(process.platform !== 'win32', 'Windows package only')
  const advancedDirectory = join(__dirname, '../../release/advanced')
  const executablePath = process.env.COPILOTIX_E2E_EXECUTABLE_PATH ?? (() => {
    const manifest = JSON.parse(readFileSync(join(advancedDirectory, 'release-manifest.json'), 'utf8')) as {
      schemaVersion: number
      artifactDirectory?: string
      runtimeArtifactDirectory?: string
      runtime: { entryPoint: string }
    }
    if (manifest.schemaVersion >= 5 && manifest.runtimeArtifactDirectory) {
      return join(advancedDirectory, '..', manifest.runtimeArtifactDirectory, 'Copilotix.exe')
    }
    const runtimeBase = manifest.schemaVersion >= 4
      ? join(advancedDirectory, '..')
      : manifest.artifactDirectory ? join(advancedDirectory, '..', manifest.artifactDirectory) : advancedDirectory
    return join(runtimeBase, manifest.runtime.entryPoint)
  })()
  // Playwright Electron.launch requires a Node inspector, intentionally fused
  // off in release binaries. Exercise the isolated packaged smoke entry instead.
  const result = await promisify(execFile)(executablePath, [PACKAGED_SMOKE_ARG], {
    cwd: dirname(executablePath), windowsHide: true, timeout: 30_000
  })
  expect(validatePackagedSmokeOutput(result, {
    appVersion: desktopPackage.version,
    electronVersion: desktopPackage.devDependencies.electron
  })).toBe(true)
})
