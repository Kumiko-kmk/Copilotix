import { expect, test, type Page } from '@playwright/test'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { createE2EWorkspace, launchElectron, seedReaderTask, mockSavedArchiveCatalog } from './helpers'

test('holds a paper still being parsed in 处理队列 without touching the other columns', async () => {
  test.setTimeout(120_000)
  const workspace = await createE2EWorkspace()
  let app: Awaited<ReturnType<typeof launchElectron>> | null = null
  try {
    for (let index = 0; index < 4; index++) {
      await seedReaderTask(workspace, { taskId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`, createdAt: '2026-10-07T12:00:00Z', englishTitle: `Archive Paper ${index}`, savedCoverFigure: true })
    }
    await seedReaderTask(workspace, { taskId: '00000000-0000-4000-8000-000000000099', createdAt: '2026-10-08T12:00:00Z', englishTitle: 'Paper Still Parsing', heldParsing: true })
    app = await launchElectron({ args: [join(__dirname, '../out/main/index.js')], env: workspace.env })
    const window = await app.firstWindow()
    await window.emulateMedia({ reducedMotion: 'reduce' })
    await expect.poll(() => window.evaluate(async () => (await window.copilotix.libraryCategories({})).categories.map((category) => `${category.name}:${category.size}`))).toEqual(['全部论文:4', '处理队列:1'])
    await window.locator('[data-edge-dock="top"]').hover()
    await window.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: /文库$/u }).click()
    const label = window.locator('.paper-archive-shelves > div > span')
    // The library opens on the newest paper, which here is the one still parsing.
    // Windows CI renders the initial archive frame in software before applying loaded categories.
    await expect(window.locator('.paper-archive-shelves small')).toHaveText('COLUMN 02 / 02', { timeout: 20_000 })
    await expect(label).toHaveText('处理队列')
    await expect(window.getByRole('heading', { name: 'Paper Still Parsing' })).toBeVisible()
    if (process.env.COPILOTIX_E2E_UI_SCREENSHOTS) await window.screenshot({ path: join(process.env.COPILOTIX_E2E_UI_SCREENSHOTS, 'library-processing-queue.png') })
    await window.getByRole('button', { name: '上一列' }).click()
    await expect(label).toHaveText('全部论文')
  } finally {
    await app?.close()
    await workspace.cleanup()
  }
})

test('turns and zooms the 3D paper network, labels nodes with translated titles and opens a paper', async () => {
  test.setTimeout(120_000)
  const workspace = await createE2EWorkspace()
  let app: Awaited<ReturnType<typeof launchElectron>> | null = null
  const topics = ['神经算子 偏微分方程 傅里叶 边界条件 网格 泛化 流体 物理信息 求解 算子学习', '注意力 机制 序列 编码器 解码器 自注意力 位置编码 词元 语言 翻译', '扩散 去噪 采样 生成模型 噪声 图像 似然 变分 马尔可夫链 先验']
  try {
    for (let index = 0; index < 18; index++) {
      const topic = topics[index % 3]!
      await seedReaderTask(workspace, {
        taskId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
        createdAt: '2026-10-07T12:00:00Z', englishTitle: `Network Paper ${index}`, savedCoverFigure: true,
        sourceMarkdown: `# Network Paper ${index}\n\n# Abstract\n\n${topic} ${topic} source ${index}\n\n# Conclusion\n\n${topic} final ${index}`,
        translatedMarkdown: `# 网络论文译名 ${index} ${topic.split(' ')[0]}\n\n# 摘要\n\n${topic} ${topic} 专有术语${index}\n\n# 结论\n\n${topic} 结语${index}`
      })
    }
    app = await launchElectron({ args: [join(__dirname, '../out/main/index.js')], env: workspace.env })
    const window = await app.firstWindow()
    await window.emulateMedia({ reducedMotion: 'reduce' })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 900))
    await expect.poll(() => window.evaluate(async () => (await window.copilotix.libraryCategories({})).categories.map((category) => category.size)), { timeout: 20_000 }).toEqual([6, 6, 6])
    await window.locator('[data-edge-dock="top"]').hover()
    await window.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: /文库$/u }).click()
    await expect(window.locator('.paper-archive-brand p')).toContainText('3 个分类', { timeout: 20_000 })
    await window.getByRole('button', { name: /管理文库/u }).click()

    const network = window.getByRole('dialog', { name: '论文网络' })
    await expect(network.locator('canvas')).toBeVisible()
    await expect(network.locator('.archive-network-head')).toContainText('18 篇')
    await expect(network.getByText('个分类')).toHaveCount(0)
    const labels = network.locator('.archive-network-label')
    await expect(labels).toHaveCount(18)
    const shownCount = () => labels.evaluateAll((items) => items.filter((item) => (item as HTMLElement).style.visibility === 'visible').length)
    // Only part of the facing side is named: the web stays readable.
    await expect.poll(shownCount).toBeGreaterThan(0)
    expect(await shownCount()).toBeLessThan(18)
    const shownText = () => labels.evaluateAll((items) => items.filter((item) => (item as HTMLElement).style.visibility === 'visible').map((item) => item.textContent ?? ''))
    expect((await shownText()).every((text) => text.startsWith('网络论文译名'))).toBe(true)
    if (process.env.COPILOTIX_E2E_UI_SCREENSHOTS) {
      await expect(window.locator('.paper-archive-brand')).toHaveCSS('opacity', '0')
      await window.screenshot({ path: join(process.env.COPILOTIX_E2E_UI_SCREENSHOTS, 'library-network-1440x900.png') })
    }

    // A group button lights that group and names all six of its papers; pressing again restores the web.
    const groups = network.getByRole('group', { name: '按分组高亮' }).getByRole('button')
    await expect(groups).toHaveCount(3)
    await groups.first().click()
    await expect(groups.first()).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(shownCount).toBe(6)
    if (process.env.COPILOTIX_E2E_UI_SCREENSHOTS) await window.screenshot({ path: join(process.env.COPILOTIX_E2E_UI_SCREENSHOTS, 'library-network-group.png') })
    await groups.first().click()
    await expect.poll(shownCount).toBeLessThan(18)

    const positions = () => labels.evaluateAll((items) => items.map((item) => (item as HTMLElement).style.transform))
    const box = (await network.locator('canvas').boundingBox())!
    const before = await positions()
    await window.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.9)
    await window.mouse.down()
    await window.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.75, { steps: 6 })
    await window.mouse.up()
    await expect.poll(positions).not.toEqual(before)

    // Zooming in spreads the papers apart on screen.
    const spread = async (): Promise<number> => {
      const shown = await labels.evaluateAll((items) => items.filter((item) => (item as HTMLElement).style.visibility === 'visible').map((item) => (item as HTMLElement).getBoundingClientRect().left))
      return Math.max(...shown) - Math.min(...shown)
    }
    const beforeZoom = await positions()
    await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await window.mouse.wheel(0, -400)
    await expect.poll(positions).not.toEqual(beforeZoom)
    expect(await spread()).toBeGreaterThan(0)
    await window.mouse.wheel(0, 400)
    await expect.poll(async () => (await positions()).join()).not.toEqual('')

    // The keyboard turns it too, and a click lands on the paper in the archive.
    const beforeKey = await positions()
    await window.locator('.archive-network-stage').focus()
    await window.keyboard.press('ArrowRight')
    await expect.poll(positions).not.toEqual(beforeKey)
    await expect.poll(() => labels.evaluateAll((items) => items.filter((item) => (item as HTMLElement).style.visibility === 'visible').length)).toBeGreaterThan(0)
    const target = labels.filter({ visible: true }).first()
    const paperId = (await target.getAttribute('data-paper-id'))!
    const title = (await target.textContent())!
    const targetBox = (await target.boundingBox())!
    await window.mouse.click(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2)
    await expect(network).toHaveCount(0)
    await expect(window.locator('.paper-archive-title')).toContainText(`Network Paper ${Number(paperId.slice(-12)) - 1}`)
    expect(title).toMatch(/^网络论文译名/u)
  } finally {
    await app?.close()
    await workspace.cleanup()
  }
})

for (const disableWebGL of [false, true]) {
  test(`paper archive search, navigation and reader return${disableWebGL ? ' without WebGL' : ''}`, async ({}, testInfo) => {
    // This case seeds 37 papers and drives the 3D archive. Hosted Windows has no GPU: the archive is
    // rasterised in software at 1-3 fps and an expanded-detail frame takes 10 s or more, so there the
    // case runs with reduced motion (see `animated` below); GPU machines keep the full animation.
    if (!disableWebGL) test.setTimeout(180_000)
    const workspace = await createE2EWorkspace()
    let app: Awaited<ReturnType<typeof launchElectron>> | null = null
    try {
      for (let index = 0; index < 37; index++) {
        await seedReaderTask(workspace, {
          taskId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
          createdAt: '2026-10-07T12:00:00Z',
          englishTitle: index === 36 ? 'Archive Alpha' : `Archive Paper ${index}`,
          savedCoverFigure: true
        })
      }
      app = await launchElectron({
        args: [join(__dirname, '../out/main/index.js')],
        env: workspace.env
      })
      const window = await app.firstWindow()
      await expect.poll(() => window.evaluate(() => typeof window.copilotix?.paperInsight?.get)).toBe('function')
      // Software rendering (no GPU) runs the case with reduced motion: assertions are shared except
      // the extraction-timing steps below, which only exist while the animation is running.
      const animated = disableWebGL || !SOFTWARE_RENDERER.test(await window.evaluate(() => {
        const gl = document.createElement('canvas').getContext('webgl2')
        const info = gl?.getExtension('WEBGL_debug_renderer_info')
        return gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : ''
      }))
      if (!animated) {
        await window.emulateMedia({ reducedMotion: 'reduce' })
        testInfo.annotations.push({ type: 'software renderer', description: 'Reduced motion; the animated extraction and return are covered on GPU machines only.' })
      }
      // Navigation covers the saved legacy archive path; provider generation has
      // its own HTTP/storage acceptance case. Completed analysis unlocks detail.
      await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('paperInsight:get')
        ipcMain.handle('paperInsight:get', () => ({ ok: true, value: {
          status: 'ready', stale: false, insight: {
            summary: 'Archive fixture', researchQuestion: 'Archive navigation', method: 'Saved analysis',
            contributions: [], findings: [], limitations: [], keywords: [],
            model: { provider: 'deepseek', name: 'deepseek-flash' },
            generatedAt: '2026-10-07T12:00:00Z', sourceRevision: 'fixture'
          }
        } }))
      })
      if (disableWebGL) {
        // Electron builds may ignore Chromium's --disable-webgl switch. Deny only WebGL
        // contexts in this isolated renderer, leaving the reader's 2D canvas operational.
        await window.evaluate(() => {
          const original = HTMLCanvasElement.prototype.getContext
          Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
            configurable: true,
            value: function (this: HTMLCanvasElement, kind: string, ...args: unknown[]) {
              return kind === 'webgl' || kind === 'webgl2' || kind === 'experimental-webgl'
                ? null : Reflect.apply(original, this, [kind, ...args])
            }
          })
        })
      }
      await mockSavedArchiveCatalog(app, window, { tldr: 'Archive fixture' })
      await window.locator('[data-edge-dock="top"]').hover()
      const navigation = window.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: /文库$/u })
      await expect(navigation).toBeVisible()
      // Preserve the revealed dock while the pointer crosses its animated edge.
      await navigation.focus()
      await navigation.click()
      const archive = window.getByRole('region', { name: '文库', exact: true })
      const fallback = archive.getByRole('heading', { name: '当前环境无法显示三维文库' })
      const canvas = archive.locator('canvas.paper-archive-canvas[data-archive-state="ready"]')
      // A canvas alone does not prove that the model loaded. Accept only ready or explicit fallback.
      await expect(canvas.or(fallback)).toBeVisible({ timeout: 15_000 })
      if (disableWebGL) await expect(fallback).toBeVisible()
      const supported = !await fallback.isVisible()
      await expect(archive.getByRole('checkbox', { name: '流畅模式' })).toHaveCount(0)
      if (supported) {
        await expect(archive.getByText('COLUMN 01 / 01', { exact: true })).toBeVisible()
        await archive.focus()
        await window.keyboard.press('ArrowRight')
        await expect(archive.getByText('COLUMN 01 / 01', { exact: true })).toBeVisible()
        await window.keyboard.press('ArrowLeft')
        await expect(archive.getByText('COLUMN 01 / 01', { exact: true })).toBeVisible()
        const index = archive.locator('.paper-archive-index strong')
        const first = await index.innerText()
        await archive.focus()
        await window.keyboard.press('ArrowDown')
        await expect(index).not.toHaveText(first)
        await window.keyboard.press('ArrowUp')
        await expect(index).toHaveText(first)
        const performance = await measureArchivePerformance(window, animated)
        const performancePath = testInfo.outputPath('archive-performance.json')
        await writeFile(performancePath, JSON.stringify(performance, null, 2))
        await testInfo.attach('archive-performance.json', { path: performancePath, contentType: 'application/json' })
      } else {
        testInfo.annotations.push({ type: 'WebGL fallback', description: '3D navigation and performance assertions are unavailable; search and reader return still run.' })
      }

      await archive.focus()
      await window.keyboard.press('/')
      const search = archive.getByRole('searchbox', { name: '搜索文库' })
      await expect(search).toBeFocused()
      await search.fill('no-such-archive-paper')
      await expect(archive.getByText('没有匹配的论文')).toBeVisible()
      await search.fill('ARCHIVE alpha')
      const results = archive.getByRole('list', { name: '搜索结果' })
      await expect(results.getByRole('button')).toHaveCount(1)
      await results.getByRole('button', { name: /Archive Alpha/u }).click()
      if (supported) {
        await expect(archive.locator('.paper-archive-title')).toHaveText('Archive Alpha')
        await expect(archive.getByRole('button', { name: '查看档案' })).toBeEnabled({ timeout: 30_000 })
        await archive.focus()
        // A held Enter repeats; only the first press may open the detail, never the reader.
        await window.keyboard.down('Enter')
        await window.keyboard.down('Enter')
        await window.keyboard.up('Enter')
        // A cold paper keeps the browse pose until its complete spread is composed and uploaded.
        await expect(archive).not.toHaveAttribute('data-detail-phase', 'closed', { timeout: 30_000 })
        // While extracting, a further Enter is ignored. Reduced motion opens at once, where a second
        // Enter would rightly open the reader, so it is pressed only during the animation.
        if (animated) await window.keyboard.press('Enter')
        await expect(window.locator('.reader-header')).toHaveCount(0)
        if (animated) {
          // Escape during extraction, then reopen during the short return. The return lasts about
          // 320 ms of wall time, so record the layer's state at every change while it is closing
          // instead of sampling once after it may already have finished.
          await archive.evaluate((root) => {
            const record: boolean[] = []
            Reflect.set(window, '__closingLayerInert', record)
            new MutationObserver(() => {
              if (root.getAttribute('data-detail-phase') !== 'closing') return
              const layer = root.querySelector('.paper-archive-detail-layer')
              if (layer) record.push(layer.hasAttribute('inert'))
            }).observe(root, { attributes: true, childList: true, subtree: true })
          })
          await window.keyboard.press('Escape')
          await expect.poll(() => window.evaluate(() => (Reflect.get(window, '__closingLayerInert') as boolean[]).length)).toBeGreaterThan(0)
          expect(await window.evaluate(() => (Reflect.get(window, '__closingLayerInert') as boolean[]).every(Boolean))).toBe(true)
        } else {
          // Reduced motion closes without a return animation.
          await window.keyboard.press('Escape')
          await expect(archive).toHaveAttribute('data-detail-phase', 'closed')
        }
        await window.keyboard.press('Enter')
        if (animated && process.platform === 'darwin') await checkFrostedCover(app, window, testInfo)
        await expect(archive).toHaveAttribute('data-detail-phase', 'open', { timeout: 20_000 })
        const abstract = archive.getByRole('tab', { name: /摘要/u })
        const structure = archive.getByRole('tab', { name: /结构/u })
        await abstract.focus()
        await window.keyboard.press('ArrowRight')
        await expect(structure).toBeFocused()
        await expect(structure).toHaveAttribute('aria-selected', 'true')
        await window.keyboard.press('Home')
        await expect(abstract).toBeFocused()
        await archive.getByRole('tabpanel').focus()
        await window.keyboard.press('ArrowDown')
        await expect(archive).toHaveAttribute('data-detail-phase', 'open')
        // Drag in the model area must neither open the reader nor dismiss detail.
        const box = await canvas.boundingBox()
        expect(box).not.toBeNull()
        const x = box!.x + box!.width * 0.28
        const y = box!.y + box!.height * 0.55
        await window.mouse.move(x, y)
        await window.mouse.down()
        await window.mouse.move(x + 60, y + 20, { steps: 5 })
        await window.mouse.up()
        await expect(archive).toHaveAttribute('data-detail-phase', 'open')
        await expect(window.locator('.reader-header')).toHaveCount(0)
        // Detail keeps search collapsed and inert; Escape returns focus to the archive.
        await window.keyboard.press('/')
        await expect(archive.locator('.paper-archive-tools')).toHaveAttribute('inert', '')
        await expect(archive.locator('#paper-archive-search')).not.toBeFocused()
        await expect(results).toHaveCount(0)
        await expect(archive).toHaveAttribute('data-detail-phase', 'open')
        await window.keyboard.press('Escape')
        await expect(archive).toHaveAttribute('data-detail-phase', 'closed')
        await expect(archive).toBeFocused()
        await window.keyboard.press('ArrowDown')
        await window.keyboard.press('ArrowDown')
        await expect(archive).toHaveAttribute('data-detail-phase', 'closed')
        await window.keyboard.press('/')
        await search.fill('ARCHIVE alpha')
        await window.keyboard.press('Enter')
        await expect(archive.locator('.paper-archive-title')).toHaveText('Archive Alpha')
        await expect(archive.getByRole('button', { name: '查看档案' })).toBeEnabled({ timeout: 30_000 })
        await window.keyboard.press('Enter')
        await expect(archive.getByRole('button', { name: '打开阅读' })).toBeVisible()
        // Explicit Open remains a shortcut, including during extraction.
        await archive.getByRole('button', { name: '打开阅读' }).click()
      }
      await expect(window.locator('.reader-header')).toBeVisible({ timeout: 30_000 })
      await expect(window.locator('.reader-title')).toHaveText('Archive Alpha')
      const markdown = window.locator('.reader-tab-panel.active .markdown-scroll')
      await expect(markdown).toHaveAttribute('data-render-state', /^(ready|error)$/, { timeout: 31_000 })
      await expect(markdown).toHaveAttribute('data-render-state', 'ready')
      await window.locator('.reader-header button').first().click()
      await expect(archive).toBeVisible()
      if (supported) {
        await expect(archive.locator('.paper-archive-title')).toHaveText('Archive Alpha')
      } else {
        await expect(fallback).toBeVisible()
        await expect(search).toBeVisible()
      }
    } finally {
      await app?.close()
      await workspace.cleanup()
    }
  })
}

test('paper archive keeps a paper whose figures were never cropped in the browse pose', async () => {
  const workspace = await createE2EWorkspace()
  let app: Awaited<ReturnType<typeof launchElectron>> | null = null
  try {
    // The fixture layout has only ambiguous/unsupported figure hints and no saved figures.json.
    await seedReaderTask(workspace, { englishTitle: 'Uncropped Paper' })
    app = await launchElectron({ args: [join(__dirname, '../out/main/index.js')], env: workspace.env })
    const window = await app.firstWindow()
    await window.emulateMedia({ reducedMotion: 'reduce' })
    await expect.poll(() => window.evaluate(() => typeof window.copilotix?.paperInsight?.get)).toBe('function')
    await mockSavedArchiveCatalog(app, window, { tldr: 'Archive fixture' })
    await window.locator('[data-edge-dock="top"]').hover()
    await window.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: /文库$/u }).click()
    const archive = window.getByRole('region', { name: '文库', exact: true })
    const fallback = archive.getByRole('heading', { name: '当前环境无法显示三维文库' })
    await expect(archive.locator('canvas.paper-archive-canvas[data-archive-state="ready"]').or(fallback)).toBeVisible({ timeout: 15_000 })
    test.skip(await fallback.isVisible(), 'The 2D fallback has no extracted cover.')
    await expect(archive.getByRole('button', { name: '查看档案' })).toBeEnabled({ timeout: 30_000 })
    await archive.focus()
    await window.keyboard.press('Enter')
    // No single-page stand-in: the paper stays closed and says why, with no reader opened.
    await expect(archive.getByRole('alert')).toHaveText('无法准备完整封面，请重试打开档案。', { timeout: 30_000 })
    await expect(archive).toHaveAttribute('data-detail-phase', 'closed')
    await expect(window.locator('.reader-header')).toHaveCount(0)
  } finally {
    await app?.close()
    await workspace.cleanup()
  }
})

// ANGLE/Metal previously rendered a black rectangle until the scan passed.
// The fully open frame alone would miss it. Sample only the raised left
// panel, leaving the intentional redaction bars on the right out of the test.
async function checkFrostedCover(app: Awaited<ReturnType<typeof launchElectron>>, page: Page, info: ReturnType<typeof test.info>) {
  const native = await app.browserWindow(page)
  await page.waitForFunction(() => document.querySelector('.paper-archive-page')?.getAttribute('data-detail-phase') === 'decrypting' &&
    document.querySelector('.paper-archive-detail')?.getAttribute('aria-busy') === 'true', null, { timeout: 10_000 })
  // Advance into the middle of the hold so the raised card fills the patch.
  await page.waitForTimeout(250)
  const patch = await native.evaluate(async win => {
    const [w, h] = win.getContentSize()
    const frame = await win.webContents.capturePage({
      x: Math.round(w! * 0.12), y: Math.round(h! * 0.38), width: Math.round(w! * 0.27), height: Math.round(h! * 0.3)
    })
    const pixels = frame.toBitmap()
    let total = 0, dark = 0, squares = 0
    for (let i = 0; i < pixels.length; i += 4) {
      const brightness = (pixels[i]! + pixels[i + 1]! + pixels[i + 2]!) / 3
      if (brightness < 38) dark++
      total += brightness
      squares += brightness * brightness
    }
    const n = pixels.length / 4, mean = total / n
    return { mean, dark: dark / n, variation: Math.sqrt(squares / n - mean * mean), png: frame.toPNG().toString('base64') }
  })
  await info.attach('archive-frosted-panel', { body: Buffer.from(patch.png, 'base64'), contentType: 'image/png' })
  expect(patch.dark).toBeLessThan(0.08)
  expect(patch.mean).toBeGreaterThan(100)
  expect(patch.variation).toBeGreaterThan(4)
}

const SOFTWARE_RENDERER = /Microsoft Basic Render|SwiftShader|llvmpipe|Software/iu

/** Scene renders since the counter was installed (each render clears the canvas). */
async function sceneRenders(window: Page): Promise<number> {
  return window.evaluate(() => {
    const proto = WebGL2RenderingContext.prototype as unknown as { clear(mask: number): void; __counted?: boolean }
    if (!proto.__counted) {
      proto.__counted = true
      const clear = proto.clear
      proto.clear = function (this: WebGL2RenderingContext, mask: number) {
        Reflect.set(window, '__sceneClears', (Number(Reflect.get(window, '__sceneClears')) || 0) + 1)
        clear.call(this, mask)
      }
    }
    return Number(Reflect.get(window, '__sceneClears')) || 0
  })
}

async function measureArchivePerformance(window: Page, animated: boolean): Promise<object> {
  await window.keyboard.press('Control+Shift+F')
  const stats = window.locator('.paper-archive-stats')
  await expect(stats).toBeVisible()
  const read = async (): Promise<{ fps: number; triangles: number; text: string }> => {
    const text = await stats.innerText()
    const match = /^(\d+) fps.*?([\d.]+)M 三角形/u.exec(text)
    expect(match, text).not.toBeNull()
    return { fps: Number(match![1]), triangles: Number(match![2]) * 1e6, text }
  }
  const keys = []
  const keyRendersBefore = await sceneRenders(window)
  for (let index = 0; index < 24; index++) {
    await window.keyboard.press('ArrowDown')
    await window.waitForTimeout(125)
    if (index >= 12 && index % 4 === 0) keys.push(await read())
  }
  console.info('Archive keyboard samples', JSON.stringify(keys))
  // Without a GPU the case runs with reduced motion: the scene settles at once and a per-second fps
  // sample can rightly read 0, so require that navigation rendered at all. GPUs keep the 30 fps target.
  if (!animated) expect(await sceneRenders(window) - keyRendersBefore).toBeGreaterThan(0)
  for (const sample of keys) {
    if (animated) expect(sample.fps, sample.text).toBeGreaterThanOrEqual(SOFTWARE_RENDERER.test(sample.text) ? 1 : 30)
    expect(sample.fps, sample.text).toBeLessThanOrEqual(70)
    expect(sample.triangles, sample.text).toBeLessThanOrEqual(3_000_000)
  }
  const box = await window.locator('.paper-archive-canvas').boundingBox()
  expect(box).not.toBeNull()
  const x = box!.x + box!.width * 0.25
  const y = box!.y + box!.height * 0.55
  await window.mouse.move(x, y)
  const dragRendersBefore = await sceneRenders(window)
  await window.mouse.down()
  const drag = []
  try {
    for (let index = 0; index < 24; index++) {
      await window.mouse.move(x + Math.sin(index / 3) * 100, y + Math.cos(index / 3) * 40)
      await window.waitForTimeout(125)
      if (index >= 12 && index % 4 === 0) drag.push(await read())
    }
  } finally {
    await window.mouse.up()
  }
  if (!animated) expect(await sceneRenders(window) - dragRendersBefore).toBeGreaterThan(0)
  for (const sample of drag) {
    if (animated) expect(sample.fps, sample.text).toBeGreaterThan(0)
    expect(sample.fps, sample.text).toBeLessThanOrEqual(70)
    expect(sample.triangles, sample.text).toBeLessThanOrEqual(3_000_000)
  }
  await window.keyboard.press('Control+Shift+F')
  return { keys, drag }
}
