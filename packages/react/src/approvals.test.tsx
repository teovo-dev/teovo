// @vitest-environment happy-dom
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { createAssistant, defineTool, memoryStorage, type Identity } from '@teovo/server'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MockLanguageModelV4 } from 'ai/test'
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import { Approvals, AssistantPanel, AssistantProvider } from './index'

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
const streamOf = (parts: unknown[]) => ({ stream: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p as LanguageModelV4StreamPart); c.close() } }) })
const say = (text: string) => streamOf([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage }])
const call = (toolName: string, input: unknown) => streamOf([{ type: 'tool-call', toolCallId: `c-${toolName}`, toolName, input: JSON.stringify(input) }, { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage }])

afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear() })

it('a change over the limit waits for approval; the owner approves it from <Approvals />', async () => {
  let who: Identity = { tenantId: 't', userId: 'nisha', role: 'staff' }
  const applied: number[] = []
  const teovo = createAssistant({
    identify: () => who, asUser: () => null, instructions: 'Help.', storage: memoryStorage(),
    models: [new MockLanguageModelV4({ doStream: [call('refund', { amount: 900 }), say('Ready to confirm.')] as never })],
    tools: [defineTool({ name: 'refund', kind: 'propose', description: 'Refund', input: z.object({ amount: z.number() }), run: ({ amount }) => ({ kind: 'refund', title: `Refund ₹${amount}`, after: { amount }, payload: { amount } }) })],
    cards: { refund: { allow: (p: { amount: number }) => p.amount <= 500 || 'Refunds over ₹500 need an owner.', approval: { roles: ['owner'] }, apply: (p: { amount: number }) => { applied.push(p.amount); return { undo: {} } }, undo: () => {} } },
  })
  const fetch = ((input: RequestInfo | URL, init?: RequestInit) => teovo.fetch(new Request(new URL(String(input), 'https://app.test'), init))) as typeof globalThis.fetch
  const first = render(<AssistantProvider endpoint="/api/assistant" fetch={fetch}><AssistantPanel /></AssistantProvider>)
  await userEvent.type(screen.getByLabelText('Message'), 'refund 900')
  await userEvent.click(screen.getByRole('button', { name: 'Send' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Confirm' }))
  await screen.findByText('Waiting for approval. Nothing has changed yet.')
  expect(applied).toEqual([])
  first.unmount()

  who = { tenantId: 't', userId: 'ravi', role: 'owner' }
  render(<AssistantProvider endpoint="/api/assistant" fetch={fetch}><Approvals userName={(id) => (id === 'nisha' ? 'Nisha' : id)} /></AssistantProvider>)
  await screen.findByText('Refund ₹900')
  expect(screen.getByText('Asked by Nisha')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
  await waitFor(() => expect(applied).toEqual([900]))
  await screen.findByText('Nothing waits for your approval.')
})
