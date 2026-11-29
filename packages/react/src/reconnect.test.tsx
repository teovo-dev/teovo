// @vitest-environment happy-dom
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { createAssistant, defineTool, memoryStorage, type AssistantConfig } from '@teovo/server'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MockLanguageModelV4 } from 'ai/test'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AssistantPanel, AssistantProvider } from './index'

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
const stream = (parts: unknown[]) => ({ stream: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p as LanguageModelV4StreamPart); c.close() } }) })
const call = (name: string) => stream([{ type: 'tool-call', toolCallId: `c-${Math.random()}`, toolName: name, input: '{}' }, { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage }])
const say = (text: string) => stream([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage }])

afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear() })

/** A shop on long runs whose first reply stream breaks after its first bytes, as when the network or server drops. */
function server(extra: Partial<AssistantConfig> = {}, breakFirst = true) {
  let open!: () => void
  const slow = new Promise<void>((r) => { open = r })
  const model = new MockLanguageModelV4({ doStream: [call('add_up'), say('The total is ₹250.')] as never })
  const teovo = createAssistant({
    identify: () => ({ tenantId: 'shop', userId: 'u1', role: 'owner' }), asUser: () => null, instructions: 'Help.', storage: memoryStorage(), models: [model],
    tools: [defineTool({ name: 'add_up', kind: 'read', description: 'Adds up', input: z.object({}), run: async () => { await slow; return { total: 250 } } })],
    runs: { asUser: () => null, heartbeatMs: 20, pollMs: 20, flushMs: 10 }, ...extra,
  })
  let broken = !breakFirst
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await teovo.fetch(new Request(new URL(String(input), 'https://app.test'), init))
    if (broken || !String(input).endsWith('/chat') || !res.body) return res
    broken = true
    // The first bytes arrive, then the connection drops.
    const reader = res.body.getReader()
    const body = new ReadableStream({
      async pull(c) {
        const r = await reader.read()
        if (!r.done) c.enqueue(r.value)
        c.error(new TypeError('network error'))
        void reader.cancel()
      },
    })
    return new Response(body, { status: res.status, headers: res.headers })
  }) as typeof globalThis.fetch
  return { fetch, open }
}

describe('a dropped connection mid-reply', () => {
  it('says it is reconnecting, reads the conversation again, and shows the reply as the server carries it on', async () => {
    const s = server()
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantPanel /></AssistantProvider>)
    await userEvent.type(await screen.findByLabelText('Message'), 'add it up')
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect((await screen.findByText('Connection lost. Reconnecting…'))).toBeTruthy()
    s.open()
    await screen.findByText('The total is ₹250.', {}, { timeout: 5000 })
    await waitFor(() => expect(screen.queryByText('Connection lost. Reconnecting…')).toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a refusal with a sentence is shown as it is, not retried', async () => {
    const s = server({ limits: { user: { messages: 0 } } }, false)
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantPanel /></AssistantProvider>)
    await userEvent.type(await screen.findByLabelText('Message'), 'hello')
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/limit|messages/i)
    expect(screen.queryByText('Connection lost. Reconnecting…')).toBeNull()
  })
})
