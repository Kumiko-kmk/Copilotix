// @vitest-environment jsdom

import React from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReaderBlock } from '@features/document/core'
import { useReaderCitationLayer } from '@features/reader/renderer/components/ReaderCitations'

const blocks: ReaderBlock[] = [
  'The experiment agrees with [1].',
  '## References',
  '[1] Smith J. Fracture mechanics. Journal of Materials. 2024.',
  '[2] Liu WK. Material modelling. Science. 2022.',
  '[3] Peng GC. Multiscale mechanics. Nature. 2021.'
].map((markdown, order) => ({ role: 'content', markdown, order, mappingIds: [] }))

function Paper({ ready, active = true }: { ready: boolean; active?: boolean }): React.JSX.Element {
  const containerRef = React.useRef<HTMLDivElement>(null)
  const articleRef = React.useRef<HTMLElement>(null)
  const card = useReaderCitationLayer({
    active, ready, containerRef, articleRef, blocks, view: 'original', contentKey: blocks, onNavigate: vi.fn()
  })
  return <div ref={containerRef} data-testid="scroll">
    <article ref={articleRef}>
      {blocks.map((block, i) => <p key={i} data-reader-block-index={i}>{block.markdown}</p>)}
    </article>
    {card}
  </div>
}

function setup() {
  const ui = render(<Paper ready={false} />)
  const marker = ui.getByText(blocks[0]!.markdown)
  const container = ui.getByTestId('scroll')
  const underPointer = vi.fn((): Element => marker)
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: underPointer })
  Object.defineProperty(document, 'caretPositionFromPoint', { configurable: true, value: () => ({ offsetNode: marker.firstChild }) })
  const move = (buttons = 0): void => { fireEvent.mouseMove(marker, { clientX: 110, clientY: 305, buttons }) }
  const ready = (): void => { ui.rerender(<Paper ready />) }
  const card = (): HTMLElement | null => ui.queryByRole('dialog', { name: '参考文献' })
  return { ui, container, marker, move, ready, underPointer, card }
}

beforeEach(() => {
  vi.useFakeTimers()
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [new DOMRect(100, 300, 24, 20)] })
})
afterEach(() => {
  cleanup()
  Reflect.deleteProperty(document, 'elementFromPoint')
  Reflect.deleteProperty(document, 'caretPositionFromPoint')
  Reflect.deleteProperty(Range.prototype, 'getClientRects')
  vi.useRealTimers()
})

describe('reference hover while the edited article is being indexed', () => {
  it('rechecks a stationary pointer against the final ranges, keeping the original hover delay', () => {
    const { move, ready, card } = setup()
    move()
    act(() => vi.advanceTimersByTime(250))
    expect(card()).toBeNull()
    ready()
    act(() => vi.advanceTimersByTime(110))
    expect(card()).toBeNull()
    act(() => vi.advanceTimersByTime(150))
    expect(card()?.textContent).toContain('Smith J.')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(card()).toBeNull()
  })

  it.each(['leave', 'escape', 'scroll', 'drag', 'click', 'blur', 'occluded', 'inactive'])(
    'drops a previous pointer on %s', action => {
      const { move, ready, card, ui, marker, container, underPointer } = setup()
      move()
      switch (action) {
        case 'leave': fireEvent.mouseLeave(container); break
        case 'escape': fireEvent.keyDown(document, { key: 'Escape' }); break
        case 'scroll': fireEvent.scroll(container); break
        case 'drag': move(1); break
        case 'click': fireEvent.mouseDown(marker); break
        case 'blur': fireEvent.blur(window); break
        case 'occluded': underPointer.mockReturnValue(document.body); break
        case 'inactive': ui.rerender(<Paper active={false} ready={false} />); break
      }
      ready()
      act(() => vi.advanceTimersByTime(400))
      expect(card()).toBeNull()
    }
  )

  it('cancels a queued opening as well as a visible card on Escape', () => {
    const { move, ready, card } = setup()
    ready()
    move()
    act(() => vi.advanceTimersByTime(65))
    fireEvent.keyDown(document, { key: 'Escape' })
    act(() => vi.advanceTimersByTime(400))
    expect(card()).toBeNull()
  })
})
