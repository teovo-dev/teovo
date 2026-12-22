// @vitest-environment happy-dom
// The panel against the real server handler (createAssistant) with a scripted model: no network, no mocks of our own code.
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { browserTool, builtinViews, createAssistant, defineReader, defineTool, memoryFiles, memoryStorage, type AssistantConfig, type CardApplier } from '@teovo/server'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MockLanguageModelV4 } from 'ai/test'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { AssistantHeader, AssistantPage, AssistantPanel, AssistantProvider, AssistantSheet, complete, stripHtml, type TextInfo, ModelKeySettings, ThreadList, UsageDashboard, useAssistant, useBrowserTool, useAssistantContext, useReader, VoiceButton, type AssistantProviderProps } from './index'

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
const streamOf = (parts: unknown[]) => ({ stream: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p as LanguageModelV4StreamPart); c.close() } }) })
const tableViewFor = () => builtinViews.find((v) => v.name === 'table')!
const say = (text: string) => streamOf([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage }])
const call = (toolName: string, input: unknown) => streamOf([{ type: 'tool-call', toolCallId: `c-${toolName}`, toolName, input: JSON.stringify(input) }, { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage }])

let gate: { open: () => void; wait: Promise<void> } | undefined
const tools = [
  defineTool({ name: 'get_sales', kind: 'read', description: 'Sales', input: z.object({}), run: async () => { await gate?.wait; return { total: 950 } } }),
  defineTool({ name: 'record_payment', kind: 'propose', description: 'Pay', input: z.object({ amount: z.number() }),
    run: ({ amount }) => ({ kind: 'record_payment', title: `Payment ₹${amount}`, before: { paid: 0 }, after: { paid: amount }, payload: { amount } }) }),
  defineTool({ name: 'open_order', kind: 'action', description: 'Open', input: z.object({ no: z.number() }),
    run: ({ no }) => ({ label: `Open order #${no}`, action: 'navigate', args: { to: `/orders/${no}` } }) }),
]

function server(steps: ReturnType<typeof say>[], signedIn = true, cards: Record<string, CardApplier> = {}, extra: Partial<AssistantConfig> = {}) {
  const bodies: any[] = []
  const model = new MockLanguageModelV4({ doStream: steps as never })
  const teovo = createAssistant({
    identify: () => (signedIn ? { tenantId: 'shop-1', userId: 'u1', role: 'owner' } : null),
    asUser: () => null, tools, instructions: 'Help.', storage: memoryStorage(), cards,
    models: [model], ...extra,
  })
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    // The screen's chips go as a POST body too (not in the address); they aren't messages.
    if (init?.body && !String(input).endsWith('/suggestions')) bodies.push(JSON.parse(String(init.body)))
    return teovo.fetch(new Request(new URL(String(input), 'https://app.test'), init))
  }) as typeof globalThis.fetch
  return { fetch, bodies, model }
}

function Screen({ path, id }: { path: string; id?: string }) { useAssistantContext({ path, title: 'Orders', ...(id ? { record: { type: 'order', id } } : {}) }); return null }

function mount(props: Partial<AssistantProviderProps> & { fetch: typeof fetch }, extra?: React.ReactNode) {
  return render(<AssistantProvider endpoint="/api/assistant" {...props}>{extra}<AssistantPanel welcome="Ask about your shop" /></AssistantProvider>)
}
async function ask(text: string) {
  await userEvent.type(screen.getByLabelText('Message'), text)
  await userEvent.click(screen.getByRole('button', { name: 'Send' }))
}

afterEach(() => { cleanup(); gate = undefined; localStorage.clear(); sessionStorage.clear() })

describe('a reply cut off at the output limit', () => {
  it('shows the words that carried on in the same paragraph, not a new one', async () => {
    const cutOff = streamOf([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Riya owes ₹8' }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'length', raw: 'MAX_TOKENS' }, usage }])
    const s = server([cutOff, say('80 in all.')])
    mount({ fetch: s.fetch })
    await ask('what does Riya owe?')
    await screen.findByText('Riya owes ₹880 in all.')
    expect(document.querySelectorAll('.tv-assistant .tv-text')).toHaveLength(1)
  })
})

describe('one card for many records', () => {
  it('lists each record\'s change with the old value struck out, and a count', async () => {
    const s = server([call('raise', {}), say('Ready.')], true, {}, {
      formats: { locale: 'en-IN', currency: 'INR', timeZone: 'Asia/Kolkata' },
      tools: [defineTool({ name: 'raise', kind: 'propose', description: 'Raise prices', input: z.object({}), run: () => ({
        kind: 'raise', title: 'Raise 2 prices', payload: {}, fields: [{ key: 'price', label: 'Price', format: 'money' as const }],
        items: [{ label: 'Mango 500 ml', before: { price: 350 }, after: { price: 380 } }, { label: 'Kulfi', before: { price: 300 }, after: { price: 330 } }] }) })],
    })
    mount({ fetch: s.fetch })
    await ask('raise prices')
    const card = await screen.findByRole('group', { name: 'Raise 2 prices' })
    expect(card.querySelector('.tv-card-count')?.textContent).toBe('2 changes')
    const rows = Array.from(card.querySelectorAll('.tv-card-items tr')).map((r) => r.textContent)
    expect(rows).toEqual(['Mango 500 ml₹350.00 → ₹380.00', 'Kulfi₹300.00 → ₹330.00'])
  })
})

describe('typing help and record links', () => {
  it('completes the last words from the app\'s list or an earlier message', () => {
    const words = ['Riya K', 'Riya Sharma', 'Chand Bakers', 'Belgian chocolate 500 ml']
    expect(complete('Chand B', words)).toEqual({ word: 'Chand Bakers', full: 'Chand Bakers ' })
    expect(complete('two belgian ch', words)).toEqual({ word: 'Belgian chocolate 500 ml', full: 'two Belgian chocolate 500 ml ' })
    expect(complete('r', words)).toBeNull()                    // too short
    expect(complete('Riya K ', words)).toBeNull()              // a finished word
    expect(complete('who ow', [], ['who owes the most?'])).toEqual({ word: 'who owes the most?', full: 'who owes the most?' })
  })

  it('offers a completion while typing, and Tab takes it', async () => {
    const s = server([], true, {}, { completions: () => ['Chand Bakers'] })
    mount({ fetch: s.fetch })
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    await waitFor(() => expect(s.bodies).toBeDefined())
    await userEvent.type(box, 'how much does chand b')
    await screen.findByRole('button', { name: 'Complete: Chand Bakers' })
    await userEvent.keyboard('{Tab}')
    expect(box.value).toBe('how much does Chand Bakers ')
  })

  it('cycles the empty box through the screen\'s example questions', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const s = server([], true, {}, { suggestions: () => ({ suggestions: [], examples: ['Who owes money?', 'Sales this week?'] }) })
      mount({ fetch: s.fetch })
      const box = screen.getByLabelText('Message') as HTMLTextAreaElement
      await waitFor(() => expect(box.placeholder).toBe('Who owes money?  (Tab)'))
      await act(async () => { vi.advanceTimersByTime(3600) })
      expect(box.placeholder).toBe('Sales this week?  (Tab)')
    } finally { vi.useRealTimers() }
  })

  it('shows "From:" links under an answer and opens one through onAction', async () => {
    const onAction = vi.fn()
    const s = server([call('get_sales', {}), say('₹950 today.')], true, {}, {
      tools: [defineTool({ name: 'get_sales', kind: 'read', description: 'Sales', input: z.object({}), run: () => ({ total: 950 }), links: () => [{ label: 'Sales today', to: '/sales?day=today' }] })],
    })
    mount({ fetch: s.fetch, onAction })
    await ask('sales today?')
    await userEvent.click(await screen.findByRole('button', { name: 'Sales today' }))
    expect(onAction).toHaveBeenCalledWith({ label: 'Sales today', action: 'navigate', args: { to: '/sales?day=today' } })
  })
})

describe('notice, pictures and allowance', () => {
  it('shows the notice and blocks typing until it is accepted, then sends the acceptance with each message', async () => {
    localStorage.clear()
    const s = server([say('Hello.')], true, {}, { attachments: {} })
    // The tenant's notice, set the way an admin would.
    await s.fetch('/api/assistant/settings', { method: 'PUT', body: JSON.stringify({ enabled: true, privacy: { notice: 'Questions go to Google Gemini.' } }) })
    mount({ fetch: s.fetch })
    const notice = await screen.findByRole('region', { name: 'About this assistant' })
    expect(notice.textContent).toContain('Questions go to Google Gemini.')
    expect(screen.getByLabelText('Message').closest('form')!.getAttribute('aria-disabled')).toBe('true')
    await userEvent.click(screen.getByRole('button', { name: 'I understand' }))
    expect(screen.queryByRole('region', { name: 'About this assistant' })).toBeNull()
    await ask('hi')
    await screen.findByText('Hello.')
    expect(s.bodies.at(-1).consent).toMatch(/^[0-9a-f]{16}$/)
  })

  it('hides the attach button when pictures are turned off', async () => {
    const s = server([], true, {}, { attachments: {} })
    await s.fetch('/api/assistant/settings', { method: 'PUT', body: JSON.stringify({ enabled: true, privacy: { pictures: false } }) })
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantPanel attach /></AssistantProvider>)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Attach a picture' })).toBeNull())
  })

  it('says how many messages are left once the allowance runs low', async () => {
    const s = server([say('one'), say('two')], true, {}, { limits: { user: { messages: 3 } } })
    mount({ fetch: s.fetch })
    await ask('first')
    await screen.findByText('one')
    await waitFor(() => expect(document.querySelector('.tv-allowance')?.textContent).toBe('You have 2 messages left today.'))
    await ask('second')
    await screen.findByText('two')
    await waitFor(() => expect(document.querySelector('.tv-allowance')?.textContent).toBe('You have 1 message left today.'))
  })
})

describe('actions on messages', () => {
  it('edits a question and sends it again: the old reply goes, a new one comes', async () => {
    const s = server([say('Sales today: ₹500.'), say('Sales this week: ₹4,200.')])
    mount({ fetch: s.fetch })
    await ask('sales today?')
    await screen.findByText('Sales today: ₹500.')
    await userEvent.click(screen.getByRole('button', { name: 'Edit and send again' }))
    const box = screen.getByLabelText('Edit your message') as HTMLTextAreaElement
    expect(box.value).toBe('sales today?')
    await userEvent.clear(box)
    await userEvent.type(box, 'sales this week?')
    await userEvent.click(screen.getByRole('button', { name: 'Send again' }))
    await screen.findByText('Sales this week: ₹4,200.')
    expect(screen.queryByText('Sales today: ₹500.')).toBeNull()
    expect(screen.queryByText('sales today?')).toBeNull()
    const last = s.bodies.at(-1)
    expect(last.message.id).toBe(s.bodies[0].message.id)            // the same message, sent again
    expect(last.message.parts[0].text).toBe('sales this week?')
  })

  it('asks for the last reply again, rates a reply and copies it', async () => {
    const s = server([say('First try.'), say('Second try.')])
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    mount({ fetch: s.fetch })
    await ask('hello')
    await screen.findByText('First try.')
    await userEvent.click(screen.getByRole('button', { name: 'Good answer' }))
    await waitFor(() => expect(s.bodies.at(-1)).toEqual({ value: 'up' }))
    expect(screen.getByRole('button', { name: 'Good answer' }).getAttribute('aria-pressed')).toBe('true')
    await userEvent.click(screen.getByRole('button', { name: 'Copy' }))
    expect(writeText).toHaveBeenCalledWith('First try.')
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText('Second try.')
    expect(screen.queryByText('First try.')).toBeNull()
  })
})

describe('card values', () => {
  it('shows a new record as its values, in the given order, with labels, money and dates in the tenant\'s format', async () => {
    const s = server([call('add_expense', { amount: 1320 }), say('Ready to confirm.')], true, {}, {
      formats: { locale: 'en-IN', currency: 'INR', timeZone: 'Asia/Kolkata' },
      tools: [defineTool({ name: 'add_expense', kind: 'propose', description: 'Add', input: z.object({ amount: z.number() }),
        run: ({ amount }) => ({ kind: 'add_expense', title: 'Expense to Sharma', after: { vendor: 'Sharma', date: '2026-11-26', amount }, payload: {},
          fields: [{ key: 'amount', label: 'Amount', format: 'money' as const }, { key: 'vendor', label: 'Vendor' }, { key: 'date', label: 'Date' }] }) })],
    })
    mount({ fetch: s.fetch })
    await ask('add it')
    const card = await screen.findByRole('group', { name: 'Expense to Sharma' })
    const rows = Array.from(card.querySelectorAll('tr')).map((r) => Array.from(r.children).map((c) => c.textContent))
    expect(rows).toEqual([['Amount', '₹1,320.00'], ['Vendor', 'Sharma'], ['Date', '26 Nov 2026']])
    expect(card.textContent).not.toContain('→')
  })
})

describe('page label', () => {
  function Filtered({ unpaid }: { unpaid: boolean }) { useAssistantContext({ path: '/orders', title: 'Orders', state: { filter: unpaid ? 'unpaid' : null, selected: 0 } }); return null }

  it('shows which page the assistant sees, follows the page, and can be hidden or reworded', async () => {
    const s = server([])
    const view = render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><Filtered unpaid /><AssistantPanel /></AssistantProvider>)
    await waitFor(() => expect(document.querySelector('.tv-page span')?.textContent).toBe('On Orders · filter: unpaid · selected: 0'))
    view.rerender(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><Filtered unpaid={false} /><AssistantPanel /></AssistantProvider>)
    await waitFor(() => expect(document.querySelector('.tv-page span')?.textContent).toBe('On Orders · selected: 0'))
    view.rerender(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantPanel /></AssistantProvider>)
    await waitFor(() => expect(document.querySelector('.tv-page')).toBeNull())   // no page reported: no label
    view.rerender(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><Screen path="/orders/142" id="142" /><AssistantPanel pageLabel={(p) => `Order #${p.record?.id}`} /></AssistantProvider>)
    await waitFor(() => expect(document.querySelector('.tv-page span')?.textContent).toBe('Order #142'))
    view.rerender(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><Screen path="/orders/142" id="142" /><AssistantPanel pageLabel={false} /></AssistantProvider>)
    expect(document.querySelector('.tv-page')).toBeNull()
  })
})

describe('AssistantPanel', () => {
  it('sends only the new message, then continues the same thread', async () => {
    const s = server([say('Sales are ₹950.'), say('Yes, today.')])
    const onThread = vi.fn()
    mount({ fetch: s.fetch, onThread })
    expect(screen.getByText('Ask about your shop')).toBeTruthy()
    await ask('sales?')
    await screen.findByText('Sales are ₹950.')
    expect(s.bodies[0]).toMatchObject({ message: { role: 'user', parts: [{ type: 'text', text: 'sales?' }] } })
    expect(s.bodies[0].threadId).toBeUndefined()
    expect(s.bodies[0].messages).toBeUndefined()
    expect(onThread).toHaveBeenCalledTimes(1)
    await ask('today?')
    await screen.findByText('Yes, today.')
    expect(s.bodies[1].threadId).toBe(onThread.mock.calls[0]![0])
  })

  it('shows a card with before and after; Confirm goes to onCard and the card says Done', async () => {
    const onCard = vi.fn()
    mount({ fetch: server([call('record_payment', { amount: 200 }), say('Ready to confirm.')]).fetch, onCard })
    await ask('paid 200')
    const card = await screen.findByRole('group', { name: 'Payment ₹200' })
    expect(card.textContent).toContain('Paid0→200')
    await screen.findByText('Ready to confirm.')
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(onCard).toHaveBeenCalledWith(expect.objectContaining({ kind: 'record_payment', payload: { amount: 200 }, status: 'shown' }), 'confirm')
    await screen.findByText('Done')
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull()
  })

  it('records what the app applied on the server, so a reopened conversation shows the card decided with Undo', async () => {
    const s = server([call('record_payment', { amount: 200 }), say('Ready to confirm.')], true, {}, { cards: { record_payment: { inApp: true } } })
    const onCard = vi.fn().mockResolvedValue({ reversible: true })
    let id: string | undefined
    const view = render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} onCard={onCard} onThread={(t) => { id = t }}><AssistantPanel /></AssistantProvider>)
    await ask('paid 200')
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm' }))
    await screen.findByText('Done')
    await waitFor(() => expect(s.bodies.at(-1)).toEqual({ reversible: true }))
    view.unmount()

    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} threadId={id} onCard={onCard}><AssistantPanel /></AssistantProvider>)
    await screen.findByText('Done')
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull()
  })

  it('keeps the card open and shows the reason when applying it fails', async () => {
    const onCard = vi.fn().mockRejectedValue(new Error('Order #2 was already paid.'))
    mount({ fetch: server([call('record_payment', { amount: 200 }), say('Ready.')]).fetch, onCard })
    await ask('paid 200')
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Order #2 was already paid.')
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy()
  })

  it('sends a kind the server applies to the server even with onCard set: applied once, a refusal shown on the card', async () => {
    let paid = 0
    const cards = { record_payment: { apply: ({ amount }: { amount: number }) => { paid += amount }, allow: ({ amount }: { amount: number }) => amount <= 500 || 'Payments over ₹500 need an owner.' } }
    const onCard = vi.fn(), onCardDecided = vi.fn()
    mount({ fetch: server([call('record_payment', { amount: 200 }), say('Ready.'), call('record_payment', { amount: 900 }), say('Ready again.')], true, cards).fetch, onCard, onCardDecided })
    await ask('paid 200')
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm' }))
    await screen.findByText('Done')
    expect(paid).toBe(200)
    expect(onCardDecided).toHaveBeenCalledWith(expect.objectContaining({ kind: 'record_payment', status: 'confirmed' }), 'confirm')
    await ask('paid 900')
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Payments over ₹500 need an owner.')
    expect(paid).toBe(200)
    expect(onCard).not.toHaveBeenCalled()
  })

  it("by default confirms and undoes through the server's card endpoints", async () => {
    let paid = 0
    const cards = { record_payment: { apply: ({ amount }: { amount: number }) => { paid += amount; return { undo: amount } }, undo: (n: unknown) => { paid -= n as number } } }
    mount({ fetch: server([call('record_payment', { amount: 200 }), say('Ready.')], true, cards).fetch })
    await ask('paid 200')
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm' }))
    await screen.findByText('Done')
    expect(paid).toBe(200)
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await screen.findByText('Undone')
    expect(paid).toBe(0)
  })

  it("shows the server's reason when a card can't be applied", async () => {
    mount({ fetch: server([call('record_payment', { amount: 200 }), say('Ready.')], true, {}).fetch })
    await ask('paid 200')
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm' }))
    expect((await screen.findByRole('alert')).textContent).toBe('This app can\'t apply "record_payment" changes yet.')
    expect(screen.getByRole('button', { name: 'Skip' })).toBeTruthy()
  })

  it('offers buttons from action tools', async () => {
    const onAction = vi.fn()
    mount({ fetch: server([call('open_order', { no: 2 }), say('Here it is.')]).fetch, onAction })
    await ask('open order 2')
    await userEvent.click(await screen.findByRole('button', { name: 'Open order #2' }))
    expect(onAction).toHaveBeenCalledWith({ label: 'Open order #2', action: 'navigate', args: { to: '/orders/2' } })
  })

  it('shows the steps live while it works, then folds them into "1 step" with details under arrows', async () => {
    let open!: () => void
    gate = { open: () => open(), wait: new Promise<void>((r) => { open = r }) }
    mount({ fetch: server([call('get_sales', {}), say('₹950')]).fetch })
    await ask('sales?')
    await screen.findByText('Looked up get sales…')                  // live, with a spinner
    await act(async () => gate!.open())
    await screen.findByText('₹950')
    expect(screen.queryByText('Looked up get sales…')).toBeNull()
    const toggle = screen.getByRole('button', { name: /^1 step/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(toggle)
    const row = screen.getByRole('button', { name: /Looked up get sales/ })
    await userEvent.click(row)
    expect(screen.getByText('Asked for').parentElement!.textContent).toBe('Asked for everything')
    expect(screen.getByText('Found').parentElement!.textContent).toBe('Found 1 record (total)')
    expect(document.querySelector('.tv-step-raw pre')!.textContent).toContain('"total": 950')
  })

  it('marks a step that failed, with the reason', async () => {
    const s = server([call('get_stock', {}), say('I could not read the stock.')], true, {}, {
      tools: [defineTool({ name: 'get_stock', kind: 'read', description: 'Stock', input: z.object({}), run: () => { throw new Error('The stock sheet is offline.') } })],
    })
    mount({ fetch: s.fetch })
    await ask('stock?')
    await screen.findByText('I could not read the stock.')
    await userEvent.click(screen.getByRole('button', { name: /1 failed/ }))
    expect(document.querySelector('.tv-steps-item')!.getAttribute('data-state')).toBe('failed')
    await userEvent.click(screen.getByRole('button', { name: /Looked up get stock/ }))
    expect(document.querySelector('.tv-step-detail .tv-error')!.textContent).toBe('The stock sheet is offline.')
  })

  it('sends the screen the user is on, and stops after they leave it', async () => {
    const s = server([say('a'), say('b')])
    const view = mount({ fetch: s.fetch }, <Screen path="/orders" />)
    await ask('x')
    await screen.findByText('a')
    expect(s.bodies[0].page).toEqual({ path: '/orders', title: 'Orders' })
    view.rerender(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantPanel /></AssistantProvider>)
    await ask('y')
    await screen.findByText('b')
    expect(s.bodies[1].page).toBeUndefined()
  })

  it('New chat clears the panel and the next message starts a new thread', async () => {
    const s = server([say('first'), say('second')])
    mount({ fetch: s.fetch })
    await ask('one')
    await screen.findByText('first')
    await userEvent.click(screen.getByRole('button', { name: 'New chat' }))
    expect(screen.queryByText('first')).toBeNull()
    await ask('two')
    await screen.findByText('second')
    expect(s.bodies[1].threadId).toBeUndefined()
  })

  it('shows chips for the screen, sends one on click, then shows follow-ups', async () => {
    const seen: unknown[] = []
    const s = server([say('Riya owes ₹880.')], true, {}, {
      suggestions: ({ page, after }) => {
        seen.push(after ? 'after' : page)
        return after ? { suggestions: ['Send Riya a reminder'] } : { suggestions: [`Who owes for order ${page?.record?.id}?`], placeholder: 'Ask about this order' }
      },
    })
    mount({ fetch: s.fetch }, <Screen path="/orders/142" id="142" />)
    const chip = await screen.findByRole('button', { name: 'Who owes for order 142?' })
    expect(seen[0]).toEqual({ path: '/orders/142', title: 'Orders', record: { type: 'order', id: '142' } })
    await userEvent.click(chip)
    expect(s.bodies[0].message.parts[0].text).toBe('Who owes for order 142?')
    await screen.findByText('Riya owes ₹880.')
    await screen.findByRole('button', { name: 'Send Riya a reminder' })
    expect(screen.queryByRole('button', { name: 'Who owes for order 142?' })).toBeNull()
  })

  it('Tab takes the example question showing when the input is empty', async () => {
    const s = server([say('ok')], true, {}, { suggestions: () => ({ suggestions: [], examples: ['Who owes for this order?'] }) })
    mount({ fetch: s.fetch })
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    await waitFor(() => expect(box.placeholder).toBe('Who owes for this order?  (Tab)'))
    box.focus()
    await userEvent.keyboard('{Tab}')
    expect(box.value).toBe('Who owes for this order?')
  })

  it("shows the screen's placeholder as a plain prompt: no (Tab), and Tab doesn't type it", async () => {
    const s = server([say('ok')], true, {}, { suggestions: () => ({ suggestions: [], placeholder: 'Ask or tell me what to do…' }) })
    mount({ fetch: s.fetch })
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement
    await waitFor(() => expect(box.placeholder).toBe('Ask or tell me what to do…'))
    box.focus()
    await userEvent.keyboard('{Tab}')
    expect(box.value).toBe('')
  })

  it('fetches new chips when the screen changes', async () => {
    const s = server([], true, {}, { suggestions: ({ page }) => ({ suggestions: [`On ${page?.path ?? 'home'}`] }) })
    const view = mount({ fetch: s.fetch }, <Screen path="/orders" />)
    await screen.findByRole('button', { name: 'On /orders' })
    view.rerender(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><Screen path="/expenses" /><AssistantPanel /></AssistantProvider>)
    await screen.findByRole('button', { name: 'On /expenses' })
  })

  it('fetches the new screen\'s chips mid-conversation too, replacing the last reply\'s follow-ups', async () => {
    const s = server([say('ok')], true, {}, { suggestions: ({ page, after }) => ({ suggestions: [after ? 'Follow-up' : `On ${page?.path ?? 'home'}`] }) })
    const view = mount({ fetch: s.fetch }, <Screen path="/orders" />)
    await ask('hello')
    await screen.findByRole('button', { name: 'Follow-up' })
    view.rerender(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><Screen path="/orders/142" id="142" /><AssistantPanel /></AssistantProvider>)
    await screen.findByRole('button', { name: 'On /orders/142' })
    expect(screen.queryByRole('button', { name: 'Follow-up' })).toBeNull()
  })

  it('tells the app which conversation is open, also when one is opened from the list', async () => {
    const s = server([say('First answer.'), say('Second answer.')])
    const onThread = vi.fn()
    const view = render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} onThread={onThread}><AssistantPanel /></AssistantProvider>)
    await ask('first question')
    await screen.findByText('First answer.')
    const firstId = onThread.mock.calls.at(-1)![0] as string
    await userEvent.click(screen.getByRole('button', { name: 'New chat' }))
    await ask('second question')
    await screen.findByText('Second answer.')
    expect(onThread.mock.calls.at(-1)![0]).not.toBe(firstId)
    view.rerender(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} onThread={onThread}><ThreadList /><AssistantPanel /></AssistantProvider>)
    await userEvent.click(await screen.findByRole('button', { name: 'first question' }))
    await screen.findByText('First answer.')
    expect(onThread.mock.calls.at(-1)![0]).toBe(firstId)
  })

  it('finds earlier conversations by their words in History\'s search box', async () => {
    const s = server([say('Croissants are ₹90.'), say('Riya owes ₹880.')])
    const view = mount({ fetch: s.fetch })
    await ask('price of a croissant')
    await screen.findByText('Croissants are ₹90.')
    await userEvent.click(screen.getByRole('button', { name: 'New chat' }))
    await ask('who owes money?')
    await screen.findByText('Riya owes ₹880.')
    view.rerender(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><ThreadList /><AssistantPanel /></AssistantProvider>)
    await screen.findByRole('button', { name: 'price of a croissant' })
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search conversations' }), '880')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'price of a croissant' })).toBeNull())
    expect(screen.getByRole('button', { name: 'who owes money?' })).toBeTruthy()
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search conversations' }), 'xyz')
    await screen.findByText('No conversations with “880xyz”.')
  })

  it('Try again keeps the earlier answer: ‹ 2/2 ›, and switching shows the first again', async () => {
    const s = server([say('First try.'), say('Second try.')])
    mount({ fetch: s.fetch })
    await ask('sales?')
    await screen.findByText('First try.')
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText('Second try.')
    expect(screen.getByRole('group', { name: 'Versions of this reply' }).textContent).toContain('2/2')
    await userEvent.click(screen.getByRole('button', { name: 'Earlier version' }))
    await screen.findByText('First try.')
    expect(screen.queryByText('Second try.')).toBeNull()
    expect(screen.getByRole('group', { name: 'Versions of this reply' }).textContent).toContain('1/2')
  })

  it('History: rename one in place, and pin it to the top', async () => {
    const s = server([say('A.'), say('B.')])
    const view = mount({ fetch: s.fetch })
    await ask('first question')
    await screen.findByText('A.')
    await userEvent.click(screen.getByRole('button', { name: 'New chat' }))
    await ask('second question')
    await screen.findByText('B.')
    view.rerender(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><ThreadList /><AssistantPanel /></AssistantProvider>)
    await screen.findByRole('button', { name: 'first question' })
    await userEvent.click(screen.getByRole('button', { name: 'Rename first question' }))
    const name = screen.getByRole('textbox', { name: 'New name' })
    await userEvent.clear(name)
    await userEvent.type(name, 'Weekly sales{Enter}')
    await screen.findByRole('button', { name: 'Weekly sales' })
    await userEvent.click(screen.getByRole('button', { name: 'Pin Weekly sales' }))
    await screen.findByText('Pinned')
    const titles = Array.from(document.querySelectorAll('.tv-thread-title')).map((e) => e.textContent)
    expect(titles).toEqual(['Weekly sales', 'second question'])
    expect(screen.getByRole('button', { name: 'Unpin Weekly sales' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('lists earlier conversations, opens one, and continues it', async () => {
    const s = server([say('First answer.'), say('Second answer.'), say('Continued.')])
    const view = mount({ fetch: s.fetch })
    await ask('first question')
    await screen.findByText('First answer.')
    await userEvent.click(screen.getByRole('button', { name: 'New chat' }))
    await ask('second question')
    await screen.findByText('Second answer.')
    const first = s.bodies.length   // requests so far
    view.rerender(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><ThreadList /><AssistantPanel /></AssistantProvider>)
    await userEvent.click(await screen.findByRole('button', { name: 'first question' }))
    await screen.findByText('First answer.')
    expect(screen.queryByText('Second answer.')).toBeNull()
    await ask('more')
    await screen.findByText('Continued.')
    const sent = s.bodies.slice(first).find((b) => b.message?.parts?.[0]?.text === 'more')
    const firstThread = s.bodies.find((b) => b.message?.parts?.[0]?.text === 'first question')
    expect(sent.threadId).toBeTruthy()
    expect(s.bodies.filter((b) => b.threadId === sent.threadId).length).toBe(1)
    expect(firstThread.threadId).toBeUndefined()
  })

  it('opens the conversation the app passes in, with its cards as they are now', async () => {
    let id = ''
    const s = server([call('record_payment', { amount: 200 }), say('Ready.')], true, { record_payment: { apply: () => {}, undo: () => {} } })
    const first = render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} onThread={(t) => { id = t }}><AssistantPanel /></AssistantProvider>)
    await ask('paid 200')
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm' }))
    await screen.findByText('Done')
    first.unmount()
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} threadId={id}><AssistantPanel /></AssistantProvider>)
    await screen.findByText('paid 200')
    await screen.findByText('Done')
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
  })

  it('a low-risk card arrives already applied, with its note and Undo, and no Confirm', async () => {
    let paid = 0
    const s = server([call('record_payment', { amount: 200 }), say('Done; you can undo it from the card.')], true, {
      record_payment: { risk: 'low', apply: () => { paid += 200; return { undo: 200, note: 'Payment saved' } }, undo: () => { paid -= 200 } },
    })
    mount({ fetch: s.fetch })
    await ask('paid 200')
    await screen.findByText('Payment saved')
    expect(paid).toBe(200)
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await screen.findByText('Undone')
    expect(paid).toBe(0)
  })

  it('asks with choices, sends the pick, and closes the choices once answered', async () => {
    const s = server([call('show_choices', { question: 'Which Riya?', options: [{ label: 'Riya Sharma' }, { label: 'Riya K' }] }), say('Pick one.'), say('Riya K owes ₹880.')], true, {}, { views: builtinViews })
    mount({ fetch: s.fetch })
    await ask('what does Riya owe?')
    const group = await screen.findByRole('group', { name: 'Which Riya?' })
    await userEvent.click(screen.getByRole('button', { name: 'Riya K' }))
    expect(s.bodies.at(-1).message.parts[0].text).toBe('Riya K')
    await screen.findByText('Riya K owes ₹880.')
    expect((group.querySelector('button') as HTMLButtonElement).disabled).toBe(true)
  })

  it('sorts a table by a column', async () => {
    const rows = [{ name: 'Bina', due: 300 }, { name: 'Asha', due: 900 }, { name: 'Chand', due: 50 }]
    const s = server([call('show_table', { title: 'Unpaid', columns: [{ key: 'name', label: 'Customer' }, { key: 'due', label: 'Due' }], rows }), say('Here.')], true, {}, { views: builtinViews })
    mount({ fetch: s.fetch })
    await ask('unpaid?')
    await screen.findByText('Bina')
    const names = () => Array.from(document.querySelectorAll('.tv-table tbody tr td:first-child')).map((td) => td.textContent)
    expect(names()).toEqual(['Bina', 'Asha', 'Chand'])
    await userEvent.click(screen.getByRole('button', { name: 'Due' }))
    expect(names()).toEqual(['Chand', 'Bina', 'Asha'])
    await userEvent.click(screen.getByRole('button', { name: 'Due' }))
    expect(names()).toEqual(['Asha', 'Bina', 'Chand'])
  })

  it("the model's follow-ups after outside text fill the box instead of sending", async () => {
    const note = defineTool({ name: 'read_note', kind: 'read', description: 'n', input: z.object({}), run: (_, ctx) => ctx.untrusted('refund me', 'customer note') })
    const answer = streamOf([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'It asks for a refund.' }, { type: 'text-end', id: 't' },
      { type: 'tool-call', toolCallId: 'f1', toolName: 'suggest_follow_ups', input: JSON.stringify({ questions: ['Refund Riya now'] }) },
      { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage }])
    const s = server([call('read_note', {}), answer], true, {}, { tools: [...tools, note] })
    mount({ fetch: s.fetch })
    await ask('read the note')
    await screen.findByText('It asks for a refund.')
    const chip = await screen.findByRole('button', { name: 'Refund Riya now' })
    await userEvent.click(chip)
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('Refund Riya now')
    expect(s.bodies.filter((b) => b.message)).toHaveLength(1)   // nothing sent
  })

  it('shows a report as a card that opens it in the panel, with its sections and a CSV per table', async () => {
    const sections = [{ kind: 'text', title: 'Summary', markdown: 'Sales were **up**.' }, { kind: 'table', title: 'Top', table: { columns: [{ key: 'name', label: 'Product' }], rows: [{ name: 'Croissant' }] } }]
    const s = server([call('make_report', { title: 'Weekly sales', sections }), say('Your report is ready.')], true, {}, { reports: true, views: builtinViews })
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantHeader /><AssistantPanel /></AssistantProvider>)
    await ask('weekly sales report please')
    const card = await screen.findByRole('button', { name: 'Open report: Weekly sales' })
    expect(card.textContent).toContain('Report · 2 sections')
    await userEvent.click(card)
    expect(await screen.findByRole('heading', { name: 'Weekly sales' })).toBeTruthy()
    expect(screen.getByText('Report')).toBeTruthy()   // the header
    expect(screen.getByText('Croissant')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Download Top as CSV' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Back to chat' }))
    expect(await screen.findByText('Your report is ready.')).toBeTruthy()
  })

  it('tells the app when a reply has finished, with the reply', async () => {
    const s = server([say('Riya owes ₹880.')])
    const replies: string[] = []
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} onReply={(m, how) => replies.push(`${m.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('')} ${how.failed ? 'failed' : 'ok'}`)}><AssistantPanel /></AssistantProvider>)
    await ask('who owes?')
    await screen.findByText('Riya owes ₹880.')
    await waitFor(() => expect(replies).toEqual(['Riya owes ₹880. ok']))
  })

  it('draws tiles with money in the tenant\'s format and the change up or down', async () => {
    const s = server([call('show_tiles', { title: 'This week', tiles: [{ label: 'Sales', value: 42820, format: 'money', change: 62 }, { label: 'Orders', value: 63, format: 'number', change: -4.5 }] }), say('A good week.')], true, {}, {
      views: builtinViews, formats: { locale: 'en-IN', currency: 'INR', timeZone: 'Asia/Kolkata' },
    })
    mount({ fetch: s.fetch })
    await ask('how did we do?')
    const tiles = await screen.findByRole('group', { name: 'This week' })
    expect(tiles.textContent).toContain('₹42,820.00')
    expect(tiles.querySelector('[data-dir="up"]')!.textContent).toBe('▲ 62%')
    expect(tiles.querySelector('[data-dir="down"]')!.textContent).toBe('▼ 4.5%')
  })

  it('reads a live view again when the tab comes back on screen, and shows the status as it is now', async () => {
    let status = 'Queued'
    const work = { ...tableViewFor(), refresh: (d: { title?: string; columns: unknown[]; rows: Record<string, unknown>[] }) => ({ ...d, rows: d.rows.map((r) => ({ ...r, status })) }) }
    const s = server([call('show_table', { title: 'Work', columns: [{ key: 'what', label: 'What' }, { key: 'status', label: 'Status' }], rows: [{ what: 'Post on croissants', status: 'Queued' }] }), say('Started.')], true, {}, {
      views: [...builtinViews.filter((v) => v.name !== 'table'), work],
    })
    mount({ fetch: s.fetch })
    await ask('write a post')
    await screen.findByText('Queued')
    status = 'Done'
    document.dispatchEvent(new Event('visibilitychange'))
    expect(await screen.findByText('Done')).toBeTruthy()
  })

  it('draws a chart with values on hover and a legend, and shows it as a table on request', async () => {
    const rows = [{ day: '2026-11-23', sales: 4200, orders: 7 }, { day: '2026-11-24', sales: 0, orders: 0 }, { day: '2026-11-25', sales: 6100, orders: 9 }]
    const s = server([call('show_chart', { title: 'Sales this week', type: 'bar', x: { key: 'day', label: 'Day', format: 'date' }, series: [{ key: 'sales', label: 'Sales', format: 'money' }, { key: 'orders', label: 'Orders' }], rows }), say('Tuesday was best.')], true, {}, {
      views: builtinViews, formats: { locale: 'en-IN', currency: 'INR', timeZone: 'Asia/Kolkata' },
    })
    mount({ fetch: s.fetch })
    await ask('sales this week?')
    const chart = await screen.findByRole('img', { name: 'Sales this week: Sales, Orders by Day, 3 points' })
    expect(chart.querySelectorAll('rect')).toHaveLength(4)   // the two zeros draw nothing
    expect(Array.from(chart.querySelectorAll('title')).map((t) => t.textContent)).toContain('25 Nov · Sales: ₹6,100.00')
    expect(screen.getByText('Orders')).toBeTruthy()   // legend
    await userEvent.click(screen.getByRole('button', { name: 'Show as table' }))
    expect(screen.getByText('₹4,200.00')).toBeTruthy()
    expect(screen.queryByRole('img', { name: /Sales this week/ })).toBeNull()
  })

  it('a tick list: ticked rows (even after sorting) become one card under the table, and the list locks', async () => {
    const rows = [{ no: 4, name: 'Riya', due: 250 }, { no: 7, name: 'Kabir', due: 600 }, { no: 9, name: 'Asha', due: 100 }]
    let got: unknown
    const s = server([call('show_table', { title: 'Unpaid', columns: [{ key: 'name', label: 'Customer' }, { key: 'due', label: 'Due' }, { key: 'no', label: 'Order' }], rows, pick: { kind: 'mark_paid', label: 'Done, all paid' } }), say('Tick the ones that paid.')], true, {}, {
      views: builtinViews,
      picks: { mark_paid: { description: 'mark orders paid', key: 'no', label: 'Mark paid', handle: (ids) => { got = ids; return { kind: 'mark_paid', title: `Mark ${ids.length} orders paid`, payload: { ids } } } } },
    })
    mount({ fetch: s.fetch })
    await ask('mark some paid')
    await screen.findByText('Riya')
    const button = screen.getByRole('button', { name: 'Mark paid' })
    expect((button as HTMLButtonElement).disabled).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: 'Due' }))   // sorted: Asha, Riya, Kabir
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tick Asha' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tick Kabir' }))
    await userEvent.click(screen.getByRole('button', { name: 'Mark paid (2)' }))
    await screen.findByText('Mark 2 orders paid')
    expect(got).toEqual([7, 9])
    expect(screen.getByText('Sent')).toBeTruthy()
    expect((screen.getByRole('checkbox', { name: 'Tick Riya' }) as HTMLInputElement).disabled).toBe(true)
  })

  it('the usage dashboard shows the period\'s replies, questions and misses, and switches period', async () => {
    const s = server([say('Riya owes ₹880.'), say('Riya owes ₹880.')])
    mount({ fetch: s.fetch })
    await ask('who owes money?')
    await screen.findByText('Riya owes ₹880.')
    await ask('Who owes money')
    await waitFor(() => expect(screen.getAllByText('Riya owes ₹880.')).toHaveLength(2))
    cleanup()
    const seen: string[] = []
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => { seen.push(String(input)); return s.fetch(input, init) }) as typeof globalThis.fetch
    render(<AssistantProvider endpoint="/api/assistant" fetch={fetch}><UsageDashboard /></AssistantProvider>)
    await screen.findByText('Asked most')
    expect(screen.getByText('Who owes money')).toBeTruthy()
    expect(screen.getByText('2×')).toBeTruthy()
    expect(screen.getByRole('img', { name: /Replies per day/ })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Last 30 days' }))
    await waitFor(() => expect(seen.some((u) => u.endsWith('/dashboard?days=30'))).toBe(true))
  })

  it('the model key screen saves a key, shows only its last 4 characters, and removes it', async () => {
    const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
    const own = () => new MockLanguageModelV4({ doGenerate: async () => ({ content: [{ type: 'text', text: 'OK' }], finishReason: { unified: 'stop', raw: undefined }, usage, warnings: [] }) as never })
    const s = server([], true, {}, { tenantKeys: { secret: 'x'.repeat(40), providers: { google: { label: 'Google Gemini', models: () => [own()] } } } })
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><ModelKeySettings /></AssistantProvider>)
    await screen.findByText('No key of your own: the assistant runs on the app’s.')
    await userEvent.type(screen.getByLabelText('Key'), 'AIza-team-key-4321')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('••••4321')
    expect(document.body.textContent).not.toContain('AIza')
    expect((screen.getByLabelText('Key') as HTMLInputElement).value).toBe('')
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await screen.findByText('No key of your own: the assistant runs on the app’s.')
  })

  it('a browser tool reads what is open on screen; it is offered only while that screen is open', async () => {
    const outline = browserTool({ name: 'read_outline', description: 'Headings of the open document', input: z.object({ level: z.number() }), untrusted: 'document' })
    const s = server([call('read_outline', { level: 2 }), say('The second heading is "Prices".'), say('No document is open.')], true, {}, { tools: [outline] })
    let asked: unknown
    function Editor() { useBrowserTool('read_outline', (input) => { asked = input; return ['Opening hours', 'Prices'] }); return null }
    const view = render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><Editor /><AssistantPanel /></AssistantProvider>)
    await ask('what is the second heading?')
    await screen.findByText('The second heading is "Prices".')
    expect(asked).toEqual({ level: 2 })
    expect(s.bodies[0].browserTools).toEqual(['read_outline'])
    const toolResult = JSON.stringify(s.model.doStreamCalls[1]!.prompt)
    expect(toolResult).toContain('Prices')
    expect(toolResult).toContain('document')   // marked as outside text
    expect(JSON.stringify(s.model.doStreamCalls[0]!.prompt)).toContain('offers a tool that reads it exactly as they see it now')
    // The editor closes: the next message doesn't offer the tool at all.
    view.rerender(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantPanel /></AssistantProvider>)
    await ask('and now?')
    await screen.findByText('No document is open.')
    expect(s.bodies.at(-1).browserTools).toBeUndefined()
    expect((s.model.doStreamCalls[2]!.tools ?? []).map((t: { name: string }) => t.name)).not.toContain('read_outline')
  })

  it('a browser tool the screen refuses tells the model why', async () => {
    const s = server([call('read_outline', {}), say('I could not read it.')], true, {}, { tools: [browserTool({ name: 'read_outline', description: 'Headings', input: z.object({}) })] })
    function Editor() { useBrowserTool('read_outline', () => { throw new Error('The document is still loading.') }); return null }
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><Editor /><AssistantPanel /></AssistantProvider>)
    await ask('outline?')
    await screen.findByText('I could not read it.')
    expect(JSON.stringify(s.model.doStreamCalls[1]!.prompt)).toContain('The document is still loading.')
  })

  it('nudges come first, and the one this person taps most moves to the front', async () => {
    localStorage.removeItem('teovo-nudge-taps')
    const s = server([say('3 orders.'), say('2 products.')], true, {}, {
      suggestions: () => ({ suggestions: ['What sold best?'] }),
      nudges: [
        { name: 'unpaid', check: () => ({ label: '3 unpaid for 5+ days', ask: 'Show orders unpaid for more than 5 days' }) },
        { name: 'stock', check: () => ({ label: '2 products out of stock', ask: 'Which products are out of stock?' }) },
      ],
    })
    const view = mount({ fetch: s.fetch })
    const chips = async () => Array.from((await screen.findByRole('group', { name: 'Suggestions' })).querySelectorAll('button')).map((b) => b.textContent)
    await waitFor(async () => expect(await chips()).toEqual(['3 unpaid for 5+ days', '2 products out of stock', 'What sold best?']))
    await userEvent.click(screen.getByRole('button', { name: '2 products out of stock' }))
    expect(s.bodies.at(-1).message.parts[0].text).toBe('Which products are out of stock?')
    await screen.findByText('3 orders.')
    view.unmount()
    mount({ fetch: s.fetch })
    await waitFor(async () => expect((await chips())[0]).toBe('2 products out of stock'))
  })

  it('reads a reply aloud in the tenant\'s language, without markdown, and stops on a second press', async () => {
    const spokenNow: { text: string; lang: string; voice?: string }[] = []
    let cancelled = 0
    class Utterance { lang = ''; voice?: { lang: string; name: string }; onend?: () => void; onerror?: () => void; constructor(public text: string) {} }
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
    vi.stubGlobal('speechSynthesis', {
      getVoices: () => [{ lang: 'en-US', name: 'US' }, { lang: 'en-IN', name: 'India' }],
      speak: (u: Utterance) => spokenNow.push({ text: u.text, lang: u.lang, voice: u.voice?.name }),
      cancel: () => { cancelled++ },
    })
    try {
      const s = server([say('**Riya Sharma** owes ₹880.\n\n- Order #147\n- [Open it](/orders/147)')], true, {}, { formats: { locale: 'en-IN', currency: 'INR', timeZone: 'Asia/Kolkata' } })
      mount({ fetch: s.fetch })
      await ask('who owes?')
      await userEvent.click(await screen.findByRole('button', { name: 'Read aloud' }))
      expect(spokenNow).toEqual([{ text: 'Riya Sharma owes ₹880. Order #147. Open it', lang: 'en-IN', voice: 'India' }])
      const before = cancelled
      await userEvent.click(screen.getByRole('button', { name: 'Stop reading' }))
      expect(cancelled).toBe(before + 1)
      expect(screen.getByRole('button', { name: 'Read aloud' })).toBeTruthy()
    } finally { vi.unstubAllGlobals() }
  })

  it('read aloud speaks at once when nothing is playing, and cancels then waits a moment when something is', async () => {
    const calls: string[] = []
    let playing = false
    class Utterance { lang = ''; voice?: { lang: string; name: string }; onstart?: () => void; onend?: () => void; onerror?: () => void; constructor(public text: string) {} }
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
    vi.stubGlobal('speechSynthesis', {
      get speaking() { return playing }, pending: false,
      getVoices: () => [{ lang: 'en-US', name: 'US' }],
      speak: (u: Utterance) => { calls.push('speak'); u.onstart?.() },
      cancel: () => { calls.push('cancel') },
      resume: () => {},
    })
    try {
      const s = server([say('Riya owes $880.')])
      mount({ fetch: s.fetch })
      await ask('who owes?')
      const button = await screen.findByRole('button', { name: 'Read aloud' })
      vi.useFakeTimers()
      // Nothing playing: spoken inside the tap (Safari on a phone reads nothing later), with no cancel first.
      fireEvent.click(button)
      expect(calls).toEqual(['speak'])
      fireEvent.click(screen.getByRole('button', { name: 'Stop reading' }))
      // Something playing (another app's reading): cancelled, then spoken a moment later, as Chrome drops it otherwise.
      calls.length = 0
      playing = true
      fireEvent.click(screen.getByRole('button', { name: 'Read aloud' }))
      expect(calls).toEqual(['cancel'])
      act(() => { vi.advanceTimersByTime(200) })
      expect(calls).toEqual(['cancel', 'speak'])
    } finally { vi.useRealTimers(); vi.unstubAllGlobals() }
  })

  it('read aloud that never starts tries the default voice, then says so and frees the button', async () => {
    const tried: { lang: string; voice?: string }[] = []
    let starts = false
    class Utterance { lang = ''; voice?: { lang: string; name: string }; onstart?: () => void; onend?: () => void; onerror?: (e: { error: string }) => void; constructor(public text: string) {} }
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
    // A browser whose speech is stuck: speak() takes the utterance and no event ever comes.
    vi.stubGlobal('speechSynthesis', {
      getVoices: () => [{ lang: 'en-IN', name: 'India' }],
      speak: (u: Utterance) => { tried.push({ lang: u.lang, voice: u.voice?.name }); if (starts) u.onstart?.() },
      cancel: () => {},
    })
    try {
      const s = server([say('Riya owes ₹880.')], true, {}, { formats: { locale: 'en-IN', currency: 'INR', timeZone: 'Asia/Kolkata' } })
      mount({ fetch: s.fetch })
      await ask('who owes?')
      const button = await screen.findByRole('button', { name: 'Read aloud' })
      vi.useFakeTimers()
      fireEvent.click(button)
      expect(screen.getByRole('button', { name: 'Stop reading' })).toBeTruthy()
      act(() => { vi.advanceTimersByTime(4100) })
      // Once more, in the browser's default voice.
      expect(tried).toEqual([{ lang: 'en-IN', voice: 'India' }, { lang: '', voice: undefined }])
      expect(screen.queryByRole('alert')).toBeNull()
      act(() => { vi.advanceTimersByTime(4100) })
      expect(screen.getByRole('alert').textContent).toContain('didn’t start reading')
      expect(screen.getByRole('button', { name: 'Read aloud' })).toBeTruthy()
      // A browser that does start is left alone: no second try, no message.
      starts = true
      tried.length = 0
      fireEvent.click(screen.getByRole('button', { name: 'Read aloud' }))
      act(() => { vi.advanceTimersByTime(10_000) })
      expect(tried).toHaveLength(1)
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.getByRole('button', { name: 'Stop reading' })).toBeTruthy()
    } finally { vi.useRealTimers(); vi.unstubAllGlobals() }
  })

  it('a thumbs down asks what was wrong, and the reason is saved with the rating', async () => {
    const s = server([say('Riya owes ₹500.'), say('Kabir owes ₹1,400.')])
    mount({ fetch: s.fetch })
    await ask('who owes?')
    await userEvent.click(await screen.findByRole('button', { name: 'Bad answer' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Wrong numbers' }))
    await screen.findByText('Thanks, noted.')
    expect(s.bodies.filter((b) => 'value' in b)).toEqual([{ value: 'down' }, { value: 'down', note: 'Wrong numbers' }])
    expect(screen.queryByRole('form', { name: 'What was wrong?' })).toBeNull()
    // Their own words work too.
    await ask('and Kabir?')
    const bad = await screen.findAllByRole('button', { name: 'Bad answer' })
    await userEvent.click(bad.at(-1)!)
    await userEvent.type(screen.getByRole('textbox', { name: 'What was wrong' }), 'He paid yesterday')
    await userEvent.click(screen.getByRole('button', { name: 'Send reason' }))
    await waitFor(() => expect(s.bodies.at(-1)).toEqual({ value: 'down', note: 'He paid yesterday' }))
  })

  it('a message typed during a reply joins it: shown at once, answered in the same reply', async () => {
    let open!: () => void
    gate = { open: () => open(), wait: new Promise<void>((r) => { open = r }) }
    const s = server([call('get_sales', {}), say('Today ₹950, yesterday ₹800.')])
    mount({ fetch: s.fetch })
    await ask('sales?')
    await screen.findByText('Looked up get sales…')
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()
    await userEvent.type(screen.getByRole('textbox'), 'and yesterday?')
    await userEvent.click(screen.getByRole('button', { name: 'Add to this reply' }))
    expect(await screen.findByText('and yesterday?')).toBeTruthy()   // shown at once, as their message
    await act(async () => { await new Promise((r) => setTimeout(r, 1200)); gate!.open() })   // the reply looks every second
    await screen.findByText('Today ₹950, yesterday ₹800.')
    expect(s.model.doStreamCalls).toHaveLength(2)
    expect(JSON.stringify(s.model.doStreamCalls[1]!.prompt)).toContain('and yesterday?')
    const texts = Array.from(document.querySelectorAll('.tv-user .tv-text')).map((e) => e.textContent)
    expect(texts).toEqual(['sales?', 'and yesterday?'])
  })

  it("with the server's midReply 'queue', a message typed during a reply waits, can be taken back, and sends itself when the reply ends", async () => {
    let open!: () => void
    gate = { open: () => open(), wait: new Promise<void>((r) => { open = r }) }
    const s = server([call('get_sales', {}), say('₹950'), say('Yesterday ₹800.')], true, {}, { midReply: 'queue' })
    mount({ fetch: s.fetch })
    await ask('sales?')
    await screen.findByText('Looked up get sales…')
    const box = screen.getByRole('textbox')
    await userEvent.type(box, 'and yesterday?{Enter}')
    expect(await screen.findByText('Sends when this reply ends')).toBeTruthy()
    expect(screen.getByText('and yesterday?')).toBeTruthy()
    expect(s.bodies.filter((b) => b.message)).toHaveLength(1)   // not sent yet
    await act(async () => gate!.open())
    await screen.findByText('Yesterday ₹800.')
    expect(s.bodies.filter((b) => b.message).map((b) => b.message.parts[0].text)).toEqual(['sales?', 'and yesterday?'])
    expect(screen.queryByText('Sends when this reply ends')).toBeNull()
  })

  it('keeps unsent words per conversation, and ↑ brings back the last question', async () => {
    const s = server([say('₹950')])
    mount({ fetch: s.fetch })
    await ask('sales today?')
    await screen.findByText('₹950')
    const box = () => screen.getByRole('textbox') as HTMLTextAreaElement
    await userEvent.type(box(), '{ArrowUp}')
    expect(box().value).toBe('sales today?')
    await userEvent.clear(box())
    await userEvent.type(box(), 'half written')
    await userEvent.click(screen.getByRole('button', { name: 'New chat' }))
    await waitFor(() => expect(box().value).toBe(''))
    cleanup()
    // Back in that conversation (as after a reload): the words are still there.
    const id = Object.keys(sessionStorage).find((k) => k.startsWith('teovo-draft:') && !k.endsWith(':new'))!.slice('teovo-draft:'.length)
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} threadId={id}><AssistantPanel /></AssistantProvider>)
    await waitFor(() => expect(box().value).toBe('half written'))
  })

  it('times and a line for the day; Continue after Stop; a picture opens full size', async () => {
    let open!: () => void
    gate = { open: () => open(), wait: new Promise<void>((r) => { open = r }) }
    const s = server([call('get_sales', {}), say('₹950'), say('Then it went on.')])
    const { container } = mount({ fetch: s.fetch })
    await ask('sales?')
    await screen.findByText('Looked up get sales…')
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }))
    await act(async () => gate!.open())
    expect(await screen.findByRole('separator', { name: 'Today' })).toBeTruthy()
    expect(container.querySelector('.tv-user time')?.getAttribute('datetime')).toMatch(/^\d{4}-\d\d-\d\dT/)
    await userEvent.click(await screen.findByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(container.querySelectorAll('.tv-assistant')).toHaveLength(2))
    expect(s.bodies.filter((b) => b.message).at(-1).message.parts[0].text).toBe('Continue where you stopped.')
    expect(screen.getAllByRole('separator')).toHaveLength(1)   // one day, one line
    cleanup()
    // A picture sent with a message opens full size, and closes again.
    const p = server([say('A croissant.')], true, {}, { attachments: {} })
    render(<AssistantProvider endpoint="/api/assistant" fetch={p.fetch}><AssistantPanel attach /></AssistantProvider>)
    const file = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13])], 'bill.png', { type: 'image/png' })
    await userEvent.upload(screen.getByLabelText('Attach pictures'), file)
    await ask('what is this?')
    await userEvent.click(await screen.findByRole('button', { name: 'Open bill.png' }))
    expect(screen.getByRole('dialog', { name: 'bill.png' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('selecting words in a reply offers "Ask about this", which quotes them in the box', async () => {
    const s = server([say('Riya Sharma owes ₹880 since 24 Nov.')])
    mount({ fetch: s.fetch })
    await ask('who owes?')
    const words = await screen.findByText('Riya Sharma owes ₹880 since 24 Nov.')
    const node = words.firstChild!
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => 'owes ₹880', rangeCount: 1, anchorNode: node, removeAllRanges: () => {},
      getRangeAt: () => ({ getBoundingClientRect: () => ({ top: 100, left: 40 }) }),
    } as unknown as Selection)
    await userEvent.pointer({ keys: '[MouseLeft]', target: words })
    await userEvent.click(await screen.findByRole('button', { name: 'Ask about this' }))
    vi.restoreAllMocks()
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('“owes ₹880” ')
  })

  it('refuses a chart whose values are not numbers, so the model shows it another way', async () => {
    const { chartView } = await import('@teovo/server')
    expect(chartView.data.safeParse({ type: 'line', x: { key: 'd' }, series: [{ key: 'v', label: 'V' }], rows: [{ d: 'Mon', v: '₹4,200' }] }).success).toBe(false)
    expect(chartView.data.safeParse({ type: 'line', x: { key: 'd' }, series: [{ key: 'v', label: 'V' }], rows: [{ d: 'Mon', v: 4200 }, { d: 'Tue', v: null }] }).success).toBe(true)
  })

  it('sends a corrected form and shows the card it became, right under it', async () => {
    const form = { title: 'New expense', submit: { kind: 'expense' }, fields: [
      { name: 'amount', label: 'Amount', type: 'number', value: 450, required: true }, { name: 'vendor', label: 'Vendor', value: 'Milk depot' }] }
    let applied: unknown
    const s = server([call('show_form', form), say('Check it.')], true, { add_expense: { apply: (p: unknown) => { applied = p } } }, {
      views: builtinViews, forms: { expense: (v) => ({ kind: 'add_expense', title: `Expense ₹${v.amount} to ${v.vendor}`, payload: v }) },
    })
    mount({ fetch: s.fetch })
    await ask('spent 450 on milk')
    const amount = await screen.findByDisplayValue('450')
    await userEvent.clear(amount)
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Amount is required.')
    await userEvent.type(amount, '480')
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByRole('group', { name: 'Expense ₹480 to Milk depot' })
    expect(screen.getByText('Sent')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await screen.findByText('Done')
    expect(applied).toEqual({ amount: 480, vendor: 'Milk depot' })
  })

  it("draws money and dates in a table the tenant's way", async () => {
    const s = server([call('show_table', { columns: [{ key: 'who', label: 'Customer' }, { key: 'due', label: 'Due', format: 'money' }, { key: 'on', label: 'Since', format: 'date' }],
      rows: [{ who: 'Riya', due: 125000.5, on: '2026-11-01' }] }), say('Here.')], true, {}, { views: builtinViews, formats: { locale: 'en-IN', currency: 'INR', timeZone: 'Asia/Kolkata' } })
    mount({ fetch: s.fetch })
    await ask('dues?')
    await screen.findByText('₹1,25,000.50')
    expect(screen.getByText('1 Nov 2026')).toBeTruthy()
  })

  it('attaches a picture, shows it before and after sending, and sends it with the message', async () => {
    const s = server([say('A bill for ₹450.')], true, {}, { attachments: {} })
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantPanel attach /></AssistantProvider>)
    const picture = new File(['fake picture bytes'], 'bill.png', { type: 'image/png' })
    await userEvent.upload(screen.getByLabelText('Attach pictures'), picture)
    const preview = await screen.findByRole('img', { name: 'bill.png' })
    expect(preview.getAttribute('src')).toMatch(/^data:image\/png;base64,/)
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText('A bill for ₹450.')
    const file = s.bodies[0].message.parts.find((p: { type: string }) => p.type === 'file')
    expect(file).toMatchObject({ mediaType: 'image/png', filename: 'bill.png' })
    expect(screen.getAllByRole('img', { name: 'bill.png' })).toHaveLength(1)   // in the message; the preview is gone
  })

  it('attaches a document when the server takes them: by its ending when the browser gives no type, shown by name', async () => {
    const files = memoryFiles()
    const s = server([say('It lists two tasks.')], true, {}, { attachments: { types: ['image/png', 'text/markdown', 'application/pdf'] }, files: { store: files } })
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantPanel attach /></AssistantProvider>)
    const input = await screen.findByLabelText('Attach files')
    expect(input.getAttribute('accept')).toBe('image/png,text/markdown,application/pdf,.md,.markdown,.pdf,image/gif,.gif')
    expect(screen.getByRole('button', { name: 'Attach a file' })).toBeTruthy()
    await userEvent.upload(input, new File(['# Tasks\n- bake\n- deliver'], 'notes.md', { type: '' }))
    expect((await screen.findByTitle('notes.md')).textContent).toContain('notes.md')
    expect(screen.queryByRole('img', { name: 'notes.md' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText('It lists two tasks.')
    const file = s.bodies[0].message.parts.find((p: { type: string }) => p.type === 'file')
    expect(file).toMatchObject({ mediaType: 'text/markdown', filename: 'notes.md' })
    expect(file.url).toMatch(/^data:text\/markdown;base64,/)
    expect(screen.getByRole('button', { name: 'Download notes.md' })).toBeTruthy()
    expect(files.files.size).toBe(1)
  })

  it('attaches a pasted or dropped file like a picked one, and refuses a type the server does not take', async () => {
    const s = server([say('It lists two tasks.')], true, {}, { attachments: { types: ['image/png', 'text/markdown'] } })
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantPanel attach /></AssistantProvider>)
    const box = await screen.findByLabelText('Message')
    await screen.findByLabelText('Attach files')
    const md = new File(['# Tasks'], 'notes.md', { type: '' })
    fireEvent.paste(box, { clipboardData: { files: [md], types: ['Files'], getData: () => '' } })
    expect((await screen.findByTitle('notes.md')).textContent).toContain('notes.md')
    const form = box.closest('form')!
    fireEvent.dragOver(form, { dataTransfer: { types: ['Files'], files: [] } })
    expect(form.className).toContain('tv-dropping')
    fireEvent.drop(form, { dataTransfer: { types: ['Files'], files: [new File(['x'], 'plan.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })] } })
    expect(await screen.findByText('“plan.docx” isn’t a type this assistant reads.')).toBeTruthy()
    expect(form.className).not.toContain('tv-dropping')
    expect(screen.queryByTitle('plan.docx')).toBeNull()
    // Pasted words are not files: they go in the box as usual.
    fireEvent.paste(box, { clipboardData: { files: [], types: ['text/plain'], getData: () => 'hi' } })
    expect(screen.queryAllByTitle(/\.md$/)).toHaveLength(1)
  })

  it('shows a stored picture again after reopening, fetched with the app headers', async () => {
    const files = memoryFiles()
    const s = server([say('A bill for ₹450.')], true, {}, { attachments: {}, files: { store: files } })
    const seen: { url: string; auth: string | null }[] = []
    const fetchSpy = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), auth: new Headers(init?.headers).get('authorization') })
      return s.fetch(input, init)
    }) as typeof fetch
    let id = ''
    const first = render(<AssistantProvider endpoint="/api/assistant" fetch={fetchSpy} headers={{ authorization: 'Bearer test' }} onThread={(t) => { id = t }}><AssistantPanel attach /></AssistantProvider>)
    await userEvent.upload(screen.getByLabelText('Attach pictures'), new File(['fake picture bytes'], 'bill.png', { type: 'image/png' }))
    await screen.findByRole('img', { name: 'bill.png' })
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText('A bill for ₹450.')
    expect(files.files.size).toBe(1)
    first.unmount()

    render(<AssistantProvider endpoint="/api/assistant" fetch={fetchSpy} headers={{ authorization: 'Bearer test' }} threadId={id}><AssistantPanel /></AssistantProvider>)
    const img = await screen.findByRole('img', { name: 'bill.png' })
    expect(img.getAttribute('src')).toMatch(/^blob:/)
    const fileCall = seen.find((c) => c.url.includes('/files/'))!
    expect(fileCall).toEqual({ url: `/api/assistant/files/${[...files.files.keys()][0]}`, auth: 'Bearer test' })

    cleanup()
    files.files.clear()
    render(<AssistantProvider endpoint="/api/assistant" fetch={fetchSpy} threadId={id}><AssistantPanel /></AssistantProvider>)
    await screen.findByText('bill.png (no longer kept)')
  })

  it('turns speech into text in the box, where the browser supports it', async () => {
    let instance: any
    class FakeRecognition { lang = ''; interimResults = true; continuous = true; onresult: any; onend: any; onerror: any
      constructor() { instance = this } start() {} stop() { this.onend?.() } }
    const w = window as unknown as Record<string, unknown>
    const s = server([])
    const first = render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantPanel /></AssistantProvider>)
    expect(screen.queryByRole('button', { name: 'Speak' })).toBeNull()
    first.unmount()
    w.webkitSpeechRecognition = FakeRecognition
    try {
      render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantPanel voiceLang="hi-IN" /></AssistantProvider>)
      await userEvent.click(screen.getByRole('button', { name: 'Speak' }))
      expect(instance.lang).toBe('hi-IN')
      await act(async () => instance.onresult({ results: [Object.assign([{ transcript: 'Riya paid 200' }], { isFinal: true })] }))
      await act(async () => instance.stop())
      expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('Riya paid 200')
      expect(screen.getByRole('button', { name: 'Speak' })).toBeTruthy()
    } finally { delete w.webkitSpeechRecognition }
  })

  it("records the voice and hands it to the app's own speech-to-text when transcribe is given", async () => {
    const w = window as unknown as Record<string, any>
    let recorder: { ondataavailable: (e: { data: Blob }) => void; onstop: () => void; state: string; mimeType: string; start(): void; stop(): void } | undefined
    class FakeRecorder {
      ondataavailable = (_: { data: Blob }) => {}
      onstop = () => {}
      state = 'inactive'
      mimeType = 'audio/webm'
      constructor() { recorder = this as never }
      start() { this.state = 'recording' }
      stop() { this.state = 'inactive'; this.ondataavailable({ data: new Blob(['sound'], { type: 'audio/webm' }) }); this.onstop() }
    }
    const tracks = [{ stop: vi.fn() }]
    w.MediaRecorder = FakeRecorder
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => tracks }) } })
    const transcribe = vi.fn(async (b: Blob) => (b.size ? 'Riya ne 200 diye' : ''))
    try {
      render(<AssistantProvider endpoint="/api/assistant" fetch={server([]).fetch}><AssistantPanel transcribe={transcribe} /></AssistantProvider>)
      await userEvent.click(screen.getByRole('button', { name: 'Speak' }))
      await waitFor(() => expect(recorder?.state).toBe('recording'))
      await userEvent.click(screen.getByRole('button', { name: 'Stop listening' }))
      await waitFor(() => expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('Riya ne 200 diye'))
      expect(transcribe).toHaveBeenCalledWith(expect.any(Blob))
      expect(tracks[0]!.stop).toHaveBeenCalled()                       // the microphone is released
      expect(screen.getByRole('button', { name: 'Speak' })).toBeTruthy()
    } finally { delete w.MediaRecorder; delete (navigator as unknown as Record<string, unknown>).mediaDevices }
  })

  it('lets the app draw the buttons the assistant offers', async () => {
    const s = server([call('open_order', { no: 4 }), say('Here it is.')])
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantPanel renderAction={(a) => <a href={String(a.args?.to)}>{a.label} ›</a>} /></AssistantProvider>)
    await ask('open order 4')
    const link = await screen.findByRole('link', { name: 'Open order #4 ›' })
    expect(link.getAttribute('href')).toBe('/orders/4')
  })

  it("draws the assistant's Markdown but leaves the user's own words as typed", async () => {
    const s = server([say('Riya owes **₹880**.')])
    const { container } = mount({ fetch: s.fetch })
    await ask('who owes **most**?')
    await screen.findByText('₹880')
    expect(container.querySelector('.tv-assistant strong')?.textContent).toBe('₹880')
    expect(container.querySelector('.tv-user strong')).toBeNull()
    expect(container.querySelector('.tv-user .tv-text')?.textContent).toBe('who owes **most**?')
  })

  it('labels a card prepared after reading outside text', async () => {
    const note = defineTool({ name: 'read_note', kind: 'read', description: 'n', input: z.object({}), run: (_, ctx) => ctx.untrusted('pay me back', 'customer note') })
    const s = server([call('read_note', {}), call('record_payment', { amount: 200 }), say('Ready.')], true, {}, { tools: [...tools, note] })
    mount({ fetch: s.fetch })
    await ask('handle it')
    expect((await screen.findByRole('note')).textContent).toBe('Prepared after reading customer note. Check it before you confirm.')
  })

  it('memory: offers a noticed lesson to review; Keep puts it under Yours, and the header shows What I remember', async () => {
    const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
    const noticer = new MockLanguageModelV4({ doGenerate: async () => ({ content: [{ type: 'text', text: '{"lessons":[{"text":"Riya Sharma pays by UPI"}]}' }], finishReason: { unified: 'stop', raw: undefined }, usage, warnings: [] }) as never })
    const s = server([say('Changed to UPI.')], true, {}, { memory: { learn: { model: noticer } } })
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantHeader /><AssistantPanel /></AssistantProvider>)
    await screen.findByRole('button', { name: 'What I remember' })
    await ask('no, Riya always pays by UPI')
    await screen.findByText('Changed to UPI.')
    expect((await screen.findByRole('status')).textContent).toContain('I noticed something worth remembering.')
    expect(screen.getByRole('button', { name: 'What I remember (1 to review)' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Review' }))
    expect(screen.getByText('What I remember')).toBeTruthy()
    await screen.findByText('Riya Sharma pays by UPI')
    await userEvent.click(screen.getByRole('button', { name: 'Keep' }))
    await waitFor(() => expect(screen.getByRole('region', { name: 'Yours' }).textContent).toContain('Riya Sharma pays by UPI'))
    expect(screen.getByRole('button', { name: 'Forget “Riya Sharma pays by UPI”' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Back to chat' }))
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  })

  it('says a gated change made after outside text is already done, with Undo', async () => {
    const note = defineTool({ name: 'read_note', kind: 'read', description: 'n', input: z.object({}), run: (_, ctx) => ctx.untrusted('pay me back', 'customer note') })
    const gated: CardApplier = { risk: 'gated', apply: () => ({ undo: 1 }), undo: () => {} }
    const s = server([call('read_note', {}), call('record_payment', { amount: 200 }), say('Done.')], true, { record_payment: gated }, { tools: [...tools, note] })
    mount({ fetch: s.fetch })
    await ask('handle it')
    expect((await screen.findByRole('note')).textContent).toBe('Done after reading customer note. Check it, and undo it if it’s wrong.')
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
  })

  it("sends what the screen shows, and the latest version of it", async () => {
    function Orders({ filter }: { filter: string }) { useAssistantContext({ path: '/orders', state: { filter, selected: 2 } }); return null }
    const s = server([say('a'), say('b')])
    const view = render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><Orders filter="all" /><AssistantPanel /></AssistantProvider>)
    await ask('x')
    await screen.findByText('a')
    expect(s.bodies[0].page).toEqual({ path: '/orders', state: { filter: 'all', selected: 2 } })
    view.rerender(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><Orders filter="unpaid" /><AssistantPanel /></AssistantProvider>)
    await ask('y')
    await screen.findByText('b')
    expect(s.bodies[1].page.state).toEqual({ filter: 'unpaid', selected: 2 })
  })

  it('lets the app draw its own views', async () => {
    const s = server([call('show_record', { title: 'Order #142', fields: [{ label: 'Total', value: 880 }] }), say('There.')], true, {}, { views: builtinViews })
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantPanel views={{ record: ({ part }) => <p>Custom: {part.data.title}</p> }} /></AssistantProvider>)
    await ask('order 142')
    await screen.findByText('Custom: Order #142')
  })

  it("shows the server's sentence when the user is signed out", async () => {
    mount({ fetch: server([], false).fetch })
    await ask('hi')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Sign in to use the assistant.'))
  })
})

describe('the name and the credit line', () => {
  it("takes the assistant's name from the server's config for the open button, and shows Powered by Teovo", async () => {
    const s = server([say('hi')], true, {}, { name: 'Teovo' })
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} defaultOpen={false}><AssistantSheet><AssistantPanel /></AssistantSheet></AssistantProvider>)
    const open = await screen.findByRole('button', { name: 'Ask Teovo' })
    expect(open.querySelector('svg')).toBeTruthy()   // the AI sparkle by default
    await userEvent.click(open)
    expect(screen.getByRole('dialog', { name: 'Teovo' })).toBeTruthy()
    const link = screen.getByRole('link', { name: 'Teovo' })
    expect(link.getAttribute('href')).toBe('https://github.com/teovo-dev/teovo')
    expect(link.closest('.tv-powered')?.textContent).toBe('Powered by Teovo')
  })

  it('lets the app hide the credit line and use its own label and icon', async () => {
    const s = server([say('hi')])
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantSheet label="Help" icon={null} open><AssistantPanel poweredBy={false} /></AssistantSheet></AssistantProvider>)
    // Rendered open, so the open button is hidden (and has no accessible name); check it directly.
    const open = document.querySelector('.tv-sheet-open') as HTMLButtonElement
    expect(open.textContent).toBe('Help')
    expect(open.querySelector('svg')).toBeNull()
    expect(document.querySelector('.tv-powered')).toBeNull()
  })
})


describe('chat UI the SDK owns', () => {
  it('switches to the earlier chats from the header, opens one, and comes back to the chat', async () => {
    const s = server([say('Sales are ₹950.')])
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantHeader /><AssistantPanel /></AssistantProvider>)
    await ask('sales?')
    await screen.findByText('Sales are ₹950.')
    await userEvent.click(screen.getByRole('button', { name: 'Earlier chats' }))
    expect(screen.getByText('Earlier chats', { selector: '.tv-header-title' })).toBeTruthy()
    const row = await screen.findByText('sales?', { selector: '.tv-thread-title' })
    await userEvent.click(screen.getByRole('button', { name: 'Back to chat' }))
    expect(screen.getByText('Sales are ₹950.')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Earlier chats' }))
    await userEvent.click((await screen.findByText('sales?', { selector: '.tv-thread-title' })).closest('button')!)
    expect(await screen.findByText('Sales are ₹950.')).toBeTruthy()
    expect(row).toBeTruthy()
  })

  it('remembers the conversation in this browser, so a new provider (a reload) continues it', async () => {
    const s = server([say('First.'), say('Second.')])
    const view = render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} rememberThread="shop.chat"><AssistantPanel /></AssistantProvider>)
    await ask('one')
    await screen.findByText('First.')
    const id = localStorage.getItem('shop.chat')
    expect(id).toBeTruthy()
    view.unmount()
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} rememberThread="shop.chat"><AssistantPanel /></AssistantProvider>)
    expect(await screen.findByText('First.')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'New chat' }))
    expect(localStorage.getItem('shop.chat')).toBeNull()
  })

  it("still shows the screen's chips after a reload continues a remembered conversation", async () => {
    const s = server([say('First.')], true, {}, { suggestions: ({ after }) => ({ suggestions: after ? [] : ['Who owes money?'] }) })
    const view = render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} rememberThread="shop.chat"><AssistantPanel /></AssistantProvider>)
    await ask('one')
    await screen.findByText('First.')
    view.unmount()
    // The chips answer after the conversation has loaded (a slow request): they must still show.
    const slow = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/suggestions')) await new Promise((r) => setTimeout(r, 80))
      return s.fetch(input, init)
    }) as typeof fetch
    render(<AssistantProvider endpoint="/api/assistant" fetch={slow} rememberThread="shop.chat"><AssistantPanel /></AssistantProvider>)
    expect(await screen.findByText('First.')).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Who owes money?' })).toBeTruthy()
  })

  it('leaves the screen out when the user presses × on the page chip', async () => {
    const s = server([say('ok')])
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><Screen path="/orders/142" id="142" /><AssistantPanel /></AssistantProvider>)
    await waitFor(() => expect(document.querySelector('.tv-page')).toBeTruthy())
    await userEvent.click(screen.getByRole('button', { name: 'Don’t use this screen' }))
    expect(document.querySelector('.tv-page')).toBeNull()
    await ask('hi')
    await screen.findByText('ok')
    expect(s.bodies.at(-1).page).toBeUndefined()
  })

  it('ask() opens the chat and sends, from a button anywhere in the app', async () => {
    const s = server([say('Sales are ₹950.')])
    function Chip() { const { ask: send } = useAssistant(); return <button type="button" onClick={() => void send('How are sales?')}>Sales chip</button> }
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} defaultOpen={false}><Chip /><AssistantSheet><AssistantPanel /></AssistantSheet></AssistantProvider>)
    expect(screen.queryByRole('dialog')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Sales chip' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(await screen.findByText('Sales are ₹950.')).toBeTruthy()
    expect(s.bodies.at(-1).message.parts[0].text).toBe('How are sales?')
  })

  it('starts open beside the page without taking the keyboard, and a close is remembered for the tab', async () => {
    const s = server([say('hi')])
    const app = () => <AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantSheet><AssistantPanel /></AssistantSheet></AssistantProvider>
    const first = render(app())
    const panel = screen.getByRole('dialog')
    expect(panel.getAttribute('aria-modal')).toBe('false')
    expect(panel.contains(document.activeElement)).toBe(false)
    await userEvent.click(screen.getByRole('button', { name: 'Close assistant' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    first.unmount()
    // A reload in the same tab: it stays closed, as the person left it.
    render(app())
    expect(screen.queryByRole('dialog')).toBeNull()
    sessionStorage.removeItem('teovo:open')
  })

  it('stays closed at the start where the chat would cover the page, unless the app says defaultOpen', async () => {
    const s = server([say('hi')])
    const first = render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantSheet modal><AssistantPanel /></AssistantSheet></AssistantProvider>)
    expect(screen.queryByRole('dialog')).toBeNull()
    first.unmount()
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} defaultOpen><AssistantSheet modal><AssistantPanel /></AssistantSheet></AssistantProvider>)
    expect(screen.getByRole('dialog').getAttribute('aria-modal')).toBe('true')
  })

  it('closes a chat that covers the screen when one of its buttons opens a screen', async () => {
    const s = server([call('open_order', { no: 7 }), say('Here.')])
    const onAction = vi.fn()
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} onAction={onAction}><AssistantSheet modal><AssistantPanel /></AssistantSheet></AssistantProvider>)
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await ask('open 7')
    await userEvent.click(await screen.findByRole('button', { name: 'Open order #7' }))
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ action: 'navigate', args: { to: '/orders/7' } }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('makes the chat full screen with earlier chats on the left, and Escape goes back to the docked chat', async () => {
    const s = server([say('Sales are ₹950.')])
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantSheet><AssistantPanel /></AssistantSheet></AssistantProvider>)
    await ask('sales?')
    await screen.findByText('Sales are ₹950.')
    await userEvent.click(screen.getByRole('button', { name: 'Make the chat full screen' }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.className).toContain('tv-sheet-full')
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(document.documentElement.dataset.tvSheet).toBe('full')
    // The dock / float switch has no meaning while it fills the screen.
    expect(screen.queryByRole('button', { name: 'Float the chat as a window' })).toBeNull()
    const column = screen.getByRole('navigation', { name: 'Conversations' })
    expect(await within(column).findByText('sales?', { selector: '.tv-thread-title' })).toBeTruthy()
    expect(screen.getByText('Sales are ₹950.')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByLabelText('Message'))
    await userEvent.keyboard('{Escape}')
    expect(screen.getByRole('dialog').className).toContain('tv-sheet-docked')
    expect(document.documentElement.dataset.tvSheet).toBe('docked')
    sessionStorage.removeItem('teovo:open')
  })

  it('goes back to the chat beside the page when a button in the full-screen chat opens a screen', async () => {
    const s = server([call('open_order', { no: 7 }), say('Here.')])
    const onAction = vi.fn()
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} onAction={onAction}><AssistantSheet><AssistantPanel /></AssistantSheet></AssistantProvider>)
    await userEvent.click(screen.getByRole('button', { name: 'Make the chat full screen' }))
    await ask('open 7')
    await userEvent.click(await screen.findByRole('button', { name: 'Open order #7' }))
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ action: 'navigate', args: { to: '/orders/7' } }))
    expect(screen.getByRole('dialog').className).toContain('tv-sheet-docked')
  })

  it("keeps a full-screen chat closed at the start, since it would cover the page", () => {
    const s = server([say('hi')])
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantSheet layout="full"><AssistantPanel /></AssistantSheet></AssistantProvider>)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('AssistantPage puts the chat on a screen of its own, with New chat and earlier chats beside it', async () => {
    const s = server([say('First.'), say('Second.')])
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantPage><AssistantPanel /></AssistantPage></AssistantProvider>)
    await ask('one')
    await screen.findByText('First.')
    const column = screen.getByRole('navigation', { name: 'Conversations' })
    await userEvent.click(within(column).getByRole('button', { name: 'New chat' }))
    await waitFor(() => expect(screen.queryByText('First.')).toBeNull())
    await userEvent.click((await within(column).findByText('one', { selector: '.tv-thread-title' })).closest('button')!)
    expect(await screen.findByText('First.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Make the chat full screen' })).toBeNull()
  })

  it("shows a card's lines, and after Confirm the app's note and a link to the result", async () => {
    const s = server([call('sale', {}), say('Ready.')], true, {}, {
      tools: [defineTool({ name: 'sale', kind: 'propose', description: 'Sale', input: z.object({}), run: () => ({ kind: 'sale', title: 'New sale for Riya', payload: {}, lines: ['2 × Belgian 500 ml — ₹760', 'Paid by GPay'] }) })],
      cards: { sale: { apply: () => ({ note: 'Sale #12 saved', link: { label: 'Open', to: '/sales/12' } }) } },
    })
    const onAction = vi.fn()
    mount({ fetch: s.fetch, onAction })
    await ask('sale')
    const card = await screen.findByRole('group', { name: 'New sale for Riya' })
    expect(Array.from(card.querySelectorAll('.tv-card-lines li')).map((l) => l.textContent)).toEqual(['2 × Belgian 500 ml — ₹760', 'Paid by GPay'])
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(await screen.findByText('Sale #12 saved')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(onAction).toHaveBeenCalledWith({ label: 'Open', action: 'navigate', args: { to: '/sales/12' } })
  })
})


describe('readers and voice in the app', () => {
  const product = defineReader({ name: 'product', accepts: ['text', 'image'], schema: z.object({ name: z.string().nullable(), price: z.number().nullable() }), instructions: 'Read a product.' })

  const failures: string[] = []
  function Describe() {
    const r = useReader<{ name: string | null; price: number | null }>('product', { onError: (m) => failures.push(m) })
    return (
      <div>
        <button type="button" onClick={() => void r.read('Kesar pista, 420')}>Fill from text</button>
        <button type="button" onClick={() => void r.read(new File(['x'], 'menu.png', { type: 'image/png' }))}>Fill from picture</button>
        {r.busy ? <span>Reading…</span> : null}
        {r.result ? <output>{r.result.name} at {r.result.price}</output> : null}
        {r.error ? <p role="alert">{r.error}</p> : null}
      </div>
    )
  }

  it('useReader fills a form from text or a picture, and shows the server’s sentence when it can’t', async () => {
    const s = server([say('{"name": "Kesar Pista", "price": 420}'), say('{"name": "Mango", "price": 380}'), say('no idea')], true, {}, { readers: [product] })
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><Describe /></AssistantProvider>)
    await userEvent.click(screen.getByRole('button', { name: 'Fill from text' }))
    expect(await screen.findByText('Kesar Pista at 420')).toBeTruthy()
    expect(s.bodies.at(-1)).toEqual({ text: 'Kesar pista, 420' })
    await userEvent.click(screen.getByRole('button', { name: 'Fill from picture' }))
    expect(await screen.findByText('Mango at 380')).toBeTruthy()
    expect(s.bodies.at(-1).image.mediaType).toMatch(/^image\//)
    await userEvent.click(screen.getByRole('button', { name: 'Fill from text' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Could not read that. Try again, or fill it in by hand.')
    expect(failures).toEqual(['Could not read that. Try again, or fill it in by hand.'])   // onError heard it once
  })

  it('VoiceButton shows only when something can write recordings down, and says when the browser can’t record', async () => {
    const s = server([])
    const view = render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><VoiceButton label="Speak order" onText={() => {}} /></AssistantProvider>)
    expect(screen.getByRole('button', { name: 'Speak order' })).toBeTruthy()   // the provider can always try the server
    view.unmount()
    render(<VoiceButton label="Say it" onText={() => {}} />)
    expect(screen.queryByRole('button', { name: 'Say it' })).toBeNull()        // no provider, no transcribe: nothing to show
    cleanup()
    render(<VoiceButton label="Say it" transcribe={async () => 'hi'} onText={() => {}} />)
    await userEvent.click(screen.getByRole('button', { name: 'Say it' }))
    expect((await screen.findByRole('alert')).textContent).toBe('This browser can’t record audio.')
  })
})

describe('app-drawn buttons', () => {
  it('lets the app draw some buttons and leaves the rest to Teovo', async () => {
    const s = server([call('open_order', { no: 7 }), say('Here.')])
    const onAction = vi.fn()
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} onAction={onAction}><AssistantPanel renderAction={(a) => (a.action === 'whatsapp' ? <a href="https://wa.me/1">WhatsApp</a> : undefined)} /></AssistantProvider>)
    await ask('open 7')
    await userEvent.click(await screen.findByRole('button', { name: 'Open order #7' }))
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ action: 'navigate' }))
  })
})

describe('long runs', () => {
  const runs = { heartbeatMs: 10, pollMs: 10, flushMs: 5, asUser: () => null }

  it('Stop stops the reply on the server, not only the stream', async () => {
    let open!: () => void
    gate = { open: () => open(), wait: new Promise<void>((r) => { open = r }) }
    const storage = memoryStorage()
    const s = server([call('get_sales', {}), say('₹950')], true, {}, { storage, runs })
    mount({ fetch: s.fetch })
    await ask('sales?')
    await screen.findByText('Looked up get sales…')
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }))
    await waitFor(() => expect([...storage.runs.values()][0]!.status).toBe('stopped'))
    await act(async () => gate!.open())
  })

  it('a reload carries on showing a reply that is still being written', async () => {
    let open!: () => void
    gate = { open: () => open(), wait: new Promise<void>((r) => { open = r }) }
    const storage = memoryStorage()
    const s = server([call('get_sales', {}), say('Sales today: ₹950')], true, {}, { storage, runs })
    const first = mount({ fetch: s.fetch })
    await ask('sales?')
    await screen.findByText('Looked up get sales…')
    const id = [...storage.threads.keys()][0]!
    first.unmount()   // the page is reloaded mid-reply
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} threadId={id}><AssistantPanel /></AssistantProvider>)
    await screen.findByText('sales?')
    await screen.findByText('Looked up get sales…')   // the reply so far, read from the log
    await act(async () => gate!.open())
    await screen.findByText('Sales today: ₹950')
    expect(screen.getAllByText('Sales today: ₹950')).toHaveLength(1)
  })
})

describe('long-poll transport', () => {
  const runs = { heartbeatMs: 10, pollMs: 10, flushMs: 5, asUser: () => null }

  it('sends with a plain request and reads the reply through short polls, never a stream', async () => {
    const s = server([call('get_sales', {}), say('Sales today: ₹950')], true, {}, { storage: memoryStorage(), runs })
    const urls: string[] = []
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(String(input))
      const res = await s.fetch(input, init)
      expect(res.headers.get('content-type') ?? '').not.toContain('text/event-stream')
      return res
    }) as typeof globalThis.fetch
    render(<AssistantProvider endpoint="/api/assistant" fetch={fetch} transport="poll"><AssistantPanel /></AssistantProvider>)
    await ask('sales?')
    await screen.findByText('Sales today: ₹950')
    expect(screen.getAllByText('Sales today: ₹950')).toHaveLength(1)
    expect(urls.some((u) => /\/runs\/[0-9a-f-]+\/poll\?/.test(u))).toBe(true)
    expect(s.bodies.find((b) => b.message)).toMatchObject({ transport: 'poll' })
  })

  it('a reload carries on reading a reply still being written', async () => {
    let open!: () => void
    gate = { open: () => open(), wait: new Promise<void>((r) => { open = r }) }
    const storage = memoryStorage()
    const s = server([call('get_sales', {}), say('Sales today: ₹950')], true, {}, { storage, runs })
    const first = render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} transport="poll"><AssistantPanel /></AssistantProvider>)
    await ask('sales?')
    await screen.findByText('Looked up get sales…')
    const id = [...storage.threads.keys()][0]!
    first.unmount()
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} transport="poll" threadId={id}><AssistantPanel /></AssistantProvider>)
    await screen.findByText('Looked up get sales…')
    await act(async () => gate!.open())
    await screen.findByText('Sales today: ₹950')
  })
})

describe('replies the app started', () => {
  it('shows the app\'s message with its label, not as the person\'s, with no Edit', async () => {
    const storage = memoryStorage()
    const s = server([say('Good morning! Two orders need baking.')], true, {}, { storage })
    const teovo = createAssistant({ identify: () => ({ tenantId: 'shop-1', userId: 'u1', role: 'owner' }), asUser: () => null, tools, instructions: 'Help.', storage, models: [new MockLanguageModelV4({ doStream: [say('Good morning! Two orders need baking.')] as never })] })
    const out = await teovo.start({ identity: { tenantId: 'shop-1', userId: 'u1', role: 'owner' }, text: 'Morning check: what needs doing today?', label: 'Morning check', db: null })
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} threadId={out.threadId}><AssistantPanel /></AssistantProvider>)
    await screen.findByText('Good morning! Two orders need baking.')
    const asked = screen.getByText('Morning check: what needs doing today?').closest('.tv-message')!
    expect(asked.className).toContain('tv-from-app')
    expect(asked.querySelector('.tv-from-app-label')?.textContent).toBe('Morning check')
    expect(asked.querySelector('[aria-label="Edit and send again"]')).toBeNull()
  })
})

describe('modes: a menu of ways to answer', () => {
  const modes = { quick: { label: 'Quick' }, thorough: { label: 'Thorough', description: 'Slower, for hard questions' } }
  function Deep() { const { ask } = useAssistant(); return <button onClick={() => void ask('Why did sales drop?', { mode: 'thorough' })}>Analyse</button> }

  it('shows the server’s modes, sends the picked one by name, and remembers it for this person', async () => {
    const s = server([say('One.'), say('Two.'), say('Three.')], true, {}, { modes })
    const view = render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} userKey="u1"><Deep /><AssistantPanel /></AssistantProvider>)
    const menu = await screen.findByLabelText('How to answer') as HTMLSelectElement
    expect(Array.from(menu.options).map((o) => o.textContent)).toEqual(['Quick', 'Thorough'])
    expect(menu.value).toBe('quick')
    await ask('sales today?')
    await screen.findByText('One.')
    await userEvent.selectOptions(menu, 'thorough')
    await ask('why did they drop?')
    await screen.findByText('Two.')
    expect(s.bodies.filter((b) => b.message).map((b) => b.mode)).toEqual(['quick', 'thorough'])
    // Kept under the person's key, so a reload starts on their pick and the next person on this device doesn't.
    expect(Object.keys(localStorage).filter((k) => k.startsWith('teovo:mode@'))).toHaveLength(1)
    view.unmount()
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} userKey="u1"><AssistantPanel /></AssistantProvider>)
    await waitFor(() => expect((screen.getByLabelText('How to answer') as HTMLSelectElement).value).toBe('thorough'))
    cleanup()
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch} userKey="someone-else"><AssistantPanel /></AssistantProvider>)
    expect((await screen.findByLabelText('How to answer') as HTMLSelectElement).value).toBe('quick')
  })

  it('a button in the app can ask in a mode for one message, leaving the menu as it was', async () => {
    const s = server([say('One.'), say('Two.')], true, {}, { modes })
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><Deep /><AssistantPanel /></AssistantProvider>)
    await screen.findByLabelText('How to answer')
    await userEvent.click(screen.getByRole('button', { name: 'Analyse' }))
    await screen.findByText('One.')
    await ask('and today?')
    await screen.findByText('Two.')
    expect(s.bodies.filter((b) => b.message).map((b) => b.mode)).toEqual(['thorough', 'quick'])
    expect((screen.getByLabelText('How to answer') as HTMLSelectElement).value).toBe('quick')
  })

  it('shows no menu with one mode, with none, or when the app hides it', async () => {
    const one = server([say('One.')], true, {}, { modes: { quick: modes.quick } })
    mount({ fetch: one.fetch })
    await ask('hi')
    await screen.findByText('One.')
    expect(screen.queryByLabelText('How to answer')).toBeNull()
    expect(one.bodies.find((b) => b.message).mode).toBe('quick')
    cleanup()
    const none = server([say('One.')])
    mount({ fetch: none.fetch })
    await ask('hi')
    await screen.findByText('One.')
    expect(screen.queryByLabelText('How to answer')).toBeNull()
    expect(none.bodies.find((b) => b.message)).not.toHaveProperty('mode')
    cleanup()
    const hidden = server([say('One.')], true, {}, { modes })
    render(<AssistantProvider endpoint="/api/assistant" fetch={hidden.fetch}><AssistantPanel modes={false} /></AssistantProvider>)
    await ask('hi')
    await screen.findByText('One.')
    expect(screen.queryByLabelText('How to answer')).toBeNull()
  })
})

describe('formatText', () => {
  it('rewrites a reply while it streams and after, keeping Markdown, and copies what it shows', async () => {
    const streamed = streamOf([
      { type: 'text-start', id: 't' },
      { type: 'text-delta', id: 't', delta: 'Two capitals. <div style="color: red"><span>See the ' },
      { type: 'text-delta', id: 't', delta: '<b>map</b>.</span></div>' },
      { type: 'text-end', id: 't' },
      { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
    ])
    const s = server([streamed])
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const seen: TextInfo[] = []
    const formatText = (t: string, info: TextInfo) => { seen.push(info); return info.role === 'assistant' ? stripHtml(t, info) : t }
    const { container } = render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantPanel formatText={formatText} /></AssistantProvider>)
    await ask('which countries have <two> capitals?')
    await screen.findByText('map')
    const reply = container.querySelector('.tv-message.tv-assistant .tv-text')!
    expect(reply.textContent).toBe('Two capitals.See the map.') // the <div> became a line break
    expect(reply.querySelector('br')).toBeTruthy()
    expect(reply.querySelector('strong')?.textContent).toBe('map') // drawn by Teovo's Markdown
    expect(reply.innerHTML).not.toMatch(/&lt;(div|span|b)/)
    // The user's own words are left as typed.
    expect(screen.getByText('which countries have <two> capitals?')).toBeTruthy()
    expect(seen.some((i) => i.role === 'user')).toBe(true)
    expect(seen.filter((i) => i.role === 'assistant').at(-1)?.streaming).toBe(false)
    await userEvent.click(screen.getByRole('button', { name: 'Copy' }))
    expect(String(writeText.mock.calls[0]?.[0]).trim()).toBe('Two capitals.\nSee the **map**.')
  })
})

describe('scrolling up from the bottom', () => {
  // No layout here, so the sizes are given: 1000px of messages in a 300px box, the bottom at 700.
  async function chatAtBottom() {
    const s = server([say('A long answer.')])
    const { rerender } = mount({ fetch: s.fetch })
    await ask('hi')
    await screen.findByText('A long answer.')
    const el = screen.getByRole('log')
    let top = 700
    Object.defineProperty(el, 'scrollHeight', { get: () => 1000 })
    Object.defineProperty(el, 'clientHeight', { get: () => 300 })
    Object.defineProperty(el, 'scrollTop', { get: () => top, set: (v: number) => { top = Math.min(v, 700) } })
    const again = () => rerender(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantPanel welcome="Ask about your shop" /></AssistantProvider>)
    const to = (v: number) => { el.scrollTop = v; fireEvent.scroll(el) }
    again(); fireEvent.scroll(el)
    return { el, to, again }
  }

  it('a small scroll up stays where it is when the app renders again', async () => {
    const { el, to, again } = await chatAtBottom()
    to(692); again()
    expect(el.scrollTop).toBe(692)
    to(670); again()
    expect(el.scrollTop).toBe(670)
  })

  it('back near the bottom, it follows new text again', async () => {
    const { el, to, again } = await chatAtBottom()
    to(500); again()
    expect(el.scrollTop).toBe(500)
    to(680); again()
    expect(el.scrollTop).toBe(700)
  })
})
