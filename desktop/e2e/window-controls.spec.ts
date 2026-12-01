import { test, expect, type Page } from '@playwright/test'
import { join } from 'node:path'
import { createE2EWorkspace, launchElectron, seedReaderTask, openPaperFromLibrary } from './helpers'
async function controls(page: Page) {
  const group = page.getByRole('group', { name: '窗口控制' })
  await expect(group).toBeVisible()
  await expect(group.getByRole('button')).toHaveCount(3)
  expect(await group.locator('button').evaluateAll(buttons => buttons.every(button => {
    const box = button.getBoundingClientRect()
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    const dot = getComputedStyle(button, '::before')
    return button.contains(top) && box.width > 0 && box.y >= 0 && dot.content !== 'none' && dot.backgroundColor !== 'rgba(0, 0, 0, 0)'
  }))).toBe(true)
}
test('window controls stay visible and clickable across pages, maximize and modal overlays', async () => {
  test.skip(process.platform === 'darwin', 'macOS uses native window controls')
  const workspace = await createE2EWorkspace()
  const id = await seedReaderTask(workspace)
  const app = await launchElectron({ args: [join(__dirname, '../out/main/index.js')], env: workspace.env })
  try {
    const page = await app.firstWindow()
    for (const name of ['新解析', '文库', '设置', '新手教程', '新解析']) {
      await page.locator('[data-edge-dock="top"]').hover()
      await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: new RegExp(`${name}$`, 'u') }).click()
      await page.mouse.move(200, 200)
      await controls(page)
    }
    await openPaperFromLibrary(page, id)
    await expect(page.locator('.reader-header')).toBeVisible()
    await controls(page)
    await page.getByRole('button', { name: '最大化窗口', exact: true }).click()
    await expect(page.getByRole('button', { name: '还原窗口', exact: true })).toBeVisible()
    await controls(page)
    await page.getByRole('button', { name: '还原窗口', exact: true }).click()
    await page.getByRole('button', { name: '删除论文', exact: true }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await controls(page)
    await page.screenshot({ path: join(__dirname, '../../..', 'investigation/codex-live/window-controls-modal.png') })
  } finally { await app.close(); await workspace.cleanup() }
})

test('macOS keeps the primary window available from the Dock and closes reader windows', async () => {
  test.skip(process.platform !== 'darwin', 'requires native macOS windows and application menu')
  const workspace = await createE2EWorkspace()
  const id = await seedReaderTask(workspace)
  const app = await launchElectron({ args: [join(__dirname, '../out/main/index.js')], env: workspace.env })
  try {
    const page = await app.firstWindow()
    await expect(page.locator('.app-shell')).toBeVisible()
    await expect(page.getByRole('group', { name: '窗口控制' })).toHaveCount(0)
    const roles = await app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()?.items.flatMap(item => item.submenu?.items.map(child => child.role) ?? []) ?? [])
    expect(roles).toEqual(expect.arrayContaining(['quit', 'close', 'copy', 'paste', 'togglefullscreen']))
    const readerOpened = app.waitForEvent('window')
    await page.evaluate(documentId => window.copilotix.openDocumentWindow(documentId), id)
    const reader = await readerOpened
    expect(await reader.evaluate(() => window.copilotix.initialDocument())).toBe(id)
    const readerClosed = reader.waitForEvent('close')
    const readerWindow = await app.browserWindow(reader)
    await readerWindow.evaluate(win => win.close())
    await readerClosed
    const hidden = await app.evaluate(({ BrowserWindow }) => {
      const [main] = BrowserWindow.getAllWindows()
      main.close()
      return !main.isDestroyed() && !main.isVisible()
    })
    expect(hidden).toBe(true)
    await app.evaluate(({ app: electronApp }) => { electronApp.emit('activate') })
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())).toBe(true)
  } finally { await app.close(); await workspace.cleanup() }
})
