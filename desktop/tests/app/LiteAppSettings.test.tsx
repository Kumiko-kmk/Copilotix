// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { app, paperButton, renderApp } from './liteAppFixture'

// Keep the real settings dialogs in their own jsdom document. Ant Design retains the
// settings styles after unmount, making every later accessible-name query pay for them.
const dialogButton = (name: string) => within(screen.getByRole('dialog', { name: '有未保存的设置' })).getByRole('button', { name })

it('opens settings in a window over the open paper and returns to it without remounting the reader', async () => {
  renderApp()
  fireEvent.click(paperButton(/Older paper/u))
  await screen.findByRole('region', { name: '阅读页面' })
  fireEvent.click(screen.getByRole('button', { name: '设置' }))
  const nav = within(await screen.findByRole('navigation', { name: '设置分类' }))
  expect(nav.getAllByRole('button').map((button) => button.textContent)).toEqual(['服务', '存储', '外观'])
  // The covered page cannot be reached with Tab or a click.
  expect(document.querySelector('.lite-body')?.hasAttribute('inert')).toBe(true)
  // Only what needs attention: no usage charts, no save bar until something changed.
  expect(document.querySelector('.settings-page.is-window')).toBeTruthy()
  expect(document.querySelector('.usage-dashboard')).toBeNull()
  expect(screen.queryByText('所有更改均已保存')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '关闭设置' }))
  await waitFor(() => expect(screen.queryByRole('navigation', { name: '设置分类' })).toBeNull())
  expect(screen.getByRole('region', { name: '阅读页面' }).getAttribute('data-document')).toBe('older')
  expect(app.readerMounts.count).toBe(1)

  // Esc closes the window too.
  fireEvent.click(screen.getByRole('button', { name: '设置' }))
  const window = await screen.findByRole('navigation', { name: '设置分类' })
  fireEvent.keyDown(window, { key: 'Escape', keyCode: 27 })
  await waitFor(() => expect(screen.queryByRole('navigation', { name: '设置分类' })).toBeNull())
  expect(app.readerMounts.count).toBe(1)
})

it('keeps the unsaved-settings guard when going back or when the OS opens a paper', async () => {
  renderApp()
  fireEvent.click(screen.getByRole('button', { name: '设置' }))
  await screen.findByRole('navigation', { name: '设置分类' })
  // The services page opens first; its row switch changes which models translate.
  fireEvent.click(screen.getByRole('switch', { name: '用千问翻译' }))

  fireEvent.click(screen.getByRole('button', { name: '关闭设置' }))
  fireEvent.click(dialogButton('继续编辑'))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '有未保存的设置' })).toBeNull())
  expect(screen.getByText('有未保存的更改')).toBeTruthy()

  act(() => app.openDocument('older'))
  fireEvent.click(dialogButton('放弃并离开'))
  expect((await screen.findByRole('region', { name: '阅读页面' })).getAttribute('data-document')).toBe('older')
  expect(app.saveSettings).not.toHaveBeenCalled()
})
