// @vitest-environment happy-dom
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { createAssistant, defineTool, memoryFiles, memoryStorage, type Identity } from '@teovo/server'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MockLanguageModelV4 } from 'ai/test'
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import { AssistantProvider, RunViewer, type Action } from './index'

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
const streamOf = (parts: unknown[]) => ({ stream: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p as LanguageModelV4StreamPart); c.close() } }) })
const say = (text: string) => streamOf([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage }])
const call = (id: string, toolName: string, input: unknown) => streamOf([{ type: 'tool-call', toolCallId: id, toolName, input: JSON.stringify(input) }, { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage }])

afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear() })

/** A screenshot of a WhatsApp order becomes two order cards; the owner follows the reply in the run viewer. */
async function shop() {
  let who: Identity = { tenantId: 't', userId: 'ravi', role: 'staff' }
  const files = memoryFiles()
  const storage = memoryStorage()
  const teovo = createAssistant({
    identify: () => who, asUser: () => null, instructions: 'Help.', storage, attachments: {},
    files: { store: files, keepDays: 30 },
    models: [new MockLanguageModelV4({ doStream: [
      call('c1', 'find_customer', { name: 'Riya' }), call('c2', 'propose_order', { qty: 2 }), call('c3', 'propose_order', { qty: 5 }), say('Prepared two orders.'),
    ] as never })],
    tools: [
      defineTool({ name: 'find_customer', kind: 'read', description: 'Find', input: z.object({ name: z.string() }), run: () => [{ name: 'Riya Shop', area: 'Andheri', dueRupees: 1250 }] }),
      defineTool({ name: 'propose_order', kind: 'propose', description: 'Order', input: z.object({ qty: z.number() }), run: ({ qty }) => ({ kind: 'order', title: `Order of ${qty} tubs`, after: { tubs: qty }, payload: { qty } }) }),
    ],
    cards: { order: {
      apply: (p: { qty: number }) => ({ undo: { orderId: 100 + p.qty } }), undo: () => {},
      changed: (_p: unknown, a: { undo: unknown }) => ({ text: `Order #${(a.undo as { orderId: number }).orderId} saved`, link: { label: 'Open order', to: `/orders/${(a.undo as { orderId: number }).orderId}` } }),
    } },
  })
  const send = await teovo.fetch(new Request('https://app.test/api/assistant/chat', { method: 'POST', body: JSON.stringify({ message: { id: 'm1', role: 'user', parts: [
    { type: 'text', text: 'enter this order' }, { type: 'file', mediaType: 'image/png', filename: 'whatsapp.png', url: 'data:image/png;base64,AQID' },
  ] } }) }))
  await send.text()
  const threadId = send.headers.get('x-teovo-thread')!
  const fetch = ((input: RequestInfo | URL, init?: RequestInit) => teovo.fetch(new Request(new URL(String(input), 'https://app.test'), init))) as typeof globalThis.fetch
  const ids = (await storage.listCards(threadId)).map((c) => c.id)
  await fetch(`/api/assistant/cards/${ids[0]}/confirm`, { method: 'POST', body: '{}' })
  who = { tenantId: 't', userId: 'nisha', role: 'owner' }
  return { fetch, files, ids }
}

it('follows a reply from the picture sent, through readable steps, to each card and what it changed', async () => {
  const { fetch, ids } = await shop()
  expect(ids).toHaveLength(2)
  const actions: Action[] = []
  render(<AssistantProvider endpoint="/api/assistant" fetch={fetch} onAction={(a) => actions.push(a)}><RunViewer userName={(id) => (id === 'ravi' ? 'Ravi' : id)} /></AssistantProvider>)
  await userEvent.click(await screen.findByRole('button', { name: 'enter this order' }))

  // The picture sent, as a thumbnail that opens full size.
  const thumb = await screen.findByRole('button', { name: 'Open whatsapp.png full size' })
  await userEvent.click(thumb)
  expect(screen.getByRole('dialog', { name: 'whatsapp.png' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog')).toBeNull()

  // Each card under the step that made it: one confirmed (with what it changed), one still waiting.
  const confirmed = screen.getByLabelText('Card: Order of 2 tubs')
  expect(within(confirmed).getByText(/^Confirmed by Ravi/)).toBeTruthy()
  expect(within(confirmed).getByText('Order #102 saved')).toBeTruthy()
  await userEvent.click(within(confirmed).getByRole('button', { name: 'Open order' }))
  expect(actions).toEqual([{ label: 'Open order', action: 'navigate', args: { to: '/orders/102' } }])
  expect(within(screen.getByLabelText('Card: Order of 5 tubs')).getByText('Still waiting: nobody confirmed or skipped it')).toBeTruthy()
  expect(screen.getByText('2 cards: 1 confirmed, 1 still waiting')).toBeTruthy()

  // A step's result reads as a table, with the raw JSON a toggle away.
  const step = screen.getByText('find_customer').closest('li')!
  await userEvent.click(within(step).getByText('find_customer'))
  expect(within(step).getByRole('columnheader', { name: 'Due Rupees' })).toBeTruthy()
  expect(within(step).getByRole('cell', { name: 'Riya Shop' })).toBeTruthy()
  const toggles = within(step).getAllByRole('button', { name: 'Raw JSON' })
  await userEvent.click(toggles[1]!)
  expect(within(step).getByText(/"dueRupees": 1250/)).toBeTruthy()
})

it('says plainly when a picture is no longer kept', async () => {
  const { fetch, files } = await shop()
  files.files.clear()
  render(<AssistantProvider endpoint="/api/assistant" fetch={fetch}><RunViewer /></AssistantProvider>)
  await userEvent.click(await screen.findByRole('button', { name: 'enter this order' }))
  await waitFor(() => expect(screen.getByText('No longer kept: files are removed after 30 days')).toBeTruthy())
  expect(screen.queryByRole('button', { name: /full size/ })).toBeNull()
})
