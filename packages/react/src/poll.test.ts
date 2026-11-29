import type { UIMessage, UIMessageChunk } from 'ai'
import { describe, expect, it } from 'vitest'
import { pollTransport } from './poll'

describe('the poll transport', () => {
  it('each answered poll says the reply is still going, even with nothing new (a long tool, a queue wait)', async () => {
    const answers = [
      { attempt: 0, events: [], done: false },   // still waiting in the queue
      { attempt: 1, events: [], done: false },   // a long tool
      { attempt: 1, events: [{ seq: 0, chunks: [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Done.' }, { type: 'text-end', id: 't' }] }], done: true },
    ]
    const fetch = (async (url: string) => {
      if (url.endsWith('/chat')) return new Response(JSON.stringify({ runId: '00000000-0000-4000-8000-000000000001' }), { status: 202 })
      return new Response(JSON.stringify(answers.shift()), { status: 200 })
    }) as unknown as typeof globalThis.fetch
    const t = pollTransport<UIMessage>({ endpoint: '/api/assistant', fetch: () => fetch, headers: async () => ({}), body: () => ({}), seen: () => {}, threadId: () => undefined })
    const stream = await t.sendMessages({ messages: [], abortSignal: undefined, trigger: 'submit-message', messageId: undefined, chatId: 'c' } as never)
    const got: UIMessageChunk[] = []
    for (const r = stream.getReader(); ;) { const { done, value } = await r.read(); if (done) break; got.push(value) }
    expect(got.map((c) => c.type)).toEqual(['data-alive', 'data-alive', 'data-alive', 'text-start', 'text-delta', 'text-end'])
  })
})
