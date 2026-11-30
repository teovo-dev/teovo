// @vitest-environment happy-dom
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { createAssistant, defineTool, memoryStorage } from '@teovo/server'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { UIMessage } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AssistantPanel, AssistantProvider } from './index'
import { early, pollTransport } from './poll'

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
const stream = (parts: unknown[]) => ({ stream: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p as LanguageModelV4StreamPart); c.close() } }) })
const call = (name: string) => stream([{ type: 'tool-call', toolCallId: `c-${Math.random()}`, toolName: name, input: '{}' }, { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage }])
const say = (text: string) => stream([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage }])

afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear() })

/** A shop on long runs whose answer to the message is held back (a slow network): the server has it, the panel doesn't. */
function server() {
  let release!: () => void
  const held = new Promise<void>((r) => { release = r })
  let open!: () => void
  const slow = new Promise<void>((r) => { open = r })
  const storage = memoryStorage()
  const teovo = createAssistant({
    identify: () => ({ tenantId: 'shop', userId: 'u1', role: 'owner' }), asUser: () => null, instructions: 'Help.', storage,
    models: [new MockLanguageModelV4({ doStream: [call('add_up'), say('The total is ₹250.')] as never })],
    tools: [defineTool({ name: 'add_up', kind: 'read', description: 'Adds up', input: z.object({}), run: async (_i, ctx) => { await Promise.race([slow, new Promise((r) => ctx.signal?.addEventListener('abort', r))]); return { total: 250 } } })],
    runs: { asUser: () => null, heartbeatMs: 20, pollMs: 20, flushMs: 10 },
  })
  const stops: string[] = []
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/stop')) stops.push(url)
    // The request reaches the server whatever the panel's signal says, as a request already sent does.
    const res = teovo.fetch(new Request(new URL(url, 'https://app.test'), { ...init, signal: undefined }))
    if (url.endsWith('/chat') && init?.method === 'POST') await held
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError')
    return res
  }) as typeof globalThis.fetch
  return { fetch, release, open, storage, stops }
}

describe('Stop pressed before the server has answered the message', () => {
  it('stream: the reply the server started is stopped once its answer comes', async () => {
    const s = server()
    render(<AssistantProvider endpoint="/api/assistant" fetch={s.fetch}><AssistantPanel /></AssistantProvider>)
    await waitFor(() => expect(screen.getByLabelText('Message')).toBeTruthy())
    await new Promise((r) => setTimeout(r, 50))   // the policy (long runs) has loaded
    await userEvent.type(screen.getByLabelText('Message'), 'add it up')
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Stop' }))
    s.release()
    await waitFor(() => expect(s.stops).toHaveLength(1))
    await waitFor(() => expect([...s.storage.runs.values()].map((r) => r.status)).toEqual(['stopped']), { timeout: 3000 })
    s.open()
    await new Promise((r) => setTimeout(r, 100))
    expect(JSON.stringify([...s.storage.messages.values()])).not.toContain('The total is ₹250.')
  })

  it('poll: the same, by the run id in the late answer', async () => {
    const s = server()
    const t = pollTransport<UIMessage>({ endpoint: '/api/assistant', fetch: () => s.fetch, headers: async () => ({}), seen: () => {}, threadId: () => undefined,
      body: (m) => ({ message: m.at(-1) }) })
    const ctrl = new AbortController()
    const sent = t.sendMessages({ messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'add it up' }] }], abortSignal: ctrl.signal, trigger: 'submit-message', messageId: undefined, chatId: 'c' } as never)
    await new Promise((r) => setTimeout(r, 30))
    ctrl.abort()
    await expect(sent).rejects.toThrow('stopped')
    s.release()
    await waitFor(() => expect(s.stops[0]).toMatch(/\/runs\/[0-9a-f-]{36}\/stop$/))
    await waitFor(() => expect([...s.storage.runs.values()].map((r) => r.status)).toEqual(['stopped']), { timeout: 3000 })
  })

  it('early: rejects at once on Stop, hands the late answer over, and aborts as usual once answered', async () => {
    let answer!: (r: Response) => void
    const late: Response[] = [], seen: Response[] = []
    const ctrl = new AbortController()
    const p = early(() => new Promise<Response>((r) => { answer = r }), ctrl.signal, (r) => late.push(r), (r) => seen.push(r))
    ctrl.abort()
    await expect(p).rejects.toMatchObject({ name: 'AbortError' })
    answer(new Response('x'))
    await waitFor(() => expect(late).toHaveLength(1))
    expect(seen).toEqual([])

    let inner: AbortSignal | undefined
    const c2 = new AbortController()
    const res = await early(async ({ signal }) => { inner = signal; return new Response('y') }, c2.signal, () => {})
    expect(await res.text()).toBe('y')
    c2.abort()
    expect(inner!.aborted).toBe(true)
  })
})
