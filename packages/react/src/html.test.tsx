// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Html, htmlDocument, safeMarkup, viewBlocks } from './index'

afterEach(cleanup)

const data = { title: 'Deliveries', summary: 'Two on Monday.', html: '<style>b{color:var(--tv-accent)}</style><b>Mon</b> <a href="#x">x</a>', actions: [{ label: 'Show Monday', ask: 'Show Monday’s deliveries' }] }
const draw = (d: any, extra: { outside?: boolean; current?: boolean } = {}) => {
  const ask = vi.fn()
  render(<Html part={{ id: 'v1', view: 'html', data: d, ...(extra.outside ? { outside: true } : {}) }} current={extra.current ?? true} ask={ask} submit={async () => {}} />)
  return { ask, frame: document.querySelector('iframe') }
}

describe('html view in the panel', () => {
  it('draws in a frame with every sandbox flag off, no referrer, and a policy that loads nothing', () => {
    const { frame } = draw(data)
    expect(frame).not.toBeNull()
    // sandbox="" (present and empty): no scripts, forms, popups, top navigation or same-origin access.
    expect(frame!.getAttribute('sandbox')).toBe('')
    expect(frame!.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(frame!.hasAttribute('src')).toBe(false)
    const doc = frame!.getAttribute('srcdoc')!
    expect(doc.indexOf('Content-Security-Policy')).toBeLessThan(doc.indexOf('<b>Mon</b>'))
    expect(doc).toContain("default-src 'none'")
    expect(doc).toContain("form-action 'none'")
    expect(frame!.getAttribute('title')).toBe('Deliveries: Two on Monday.')
    expect(screen.getByText('Drawn by the assistant')).toBeTruthy()
  })

  it('draws nothing from markup that could run, load or submit, and says so', () => {
    for (const html of ['<script>fetch("/api/assistant/threads")</script>', '<img src=x onerror="parent.document.cookie">', '<form action="/api/assistant/cards"><b>x</b></form>', '<a href="https://x.test/?d=1">x</a>', '<div style="background:url(//x.test)">x</div>']) {
      cleanup()
      draw({ ...data, html })
      expect(document.querySelector('iframe')).toBeNull()
      expect(screen.getByRole('note').textContent).toContain('can’t be shown')
    }
  })

  it('gives actions as the panel’s own chips, outside the frame, that put words in the chat', async () => {
    const { ask, frame } = draw(data)
    const chip = screen.getByRole('button', { name: 'Show Monday' })
    expect(frame!.contains(chip)).toBe(false)
    await userEvent.click(chip)
    expect(ask).toHaveBeenCalledWith('Show Monday’s deliveries')
    cleanup()
    draw(data, { current: false })
    expect(screen.queryByRole('button', { name: 'Show Monday' })).toBeNull()
  })

  it('says when it was drawn after reading outside text', () => {
    draw(data, { outside: true })
    expect(screen.getByText('Drawn by the assistant after reading outside text')).toBeTruthy()
  })

  it('keeps theme colours plain and the policy first', () => {
    const doc = htmlDocument('<p>x</p>', { accent: 'red;}</style><script>x</script>', fg: '#123456' })
    expect(doc).not.toContain('<script>')
    expect(doc).toContain('--tv-fg:#123456')
    expect(safeMarkup('<p>Priority one = high</p>')).toBe(true)
  })

  it('shares and prints the title and summary, not the markup', () => {
    const blocks = viewBlocks({ view: 'html', data }, undefined)
    expect(blocks.map((b) => (b.type === 'text' ? b.text : b.type))).toEqual(['Deliveries', 'Two on Monday. (drawing in the chat)'])
  })
})
