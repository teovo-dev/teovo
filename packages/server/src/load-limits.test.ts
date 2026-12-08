import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant } from './assistant'
import { defineReader } from './readers'
import { memoryStorage } from './storage'
import { say } from './testing'
import type { Identity } from './tools'

const owner: Identity = { tenantId: 'shop', userId: 'u1', role: 'owner' }
const reader = defineReader({ name: 'expense', accepts: ['text'], schema: z.object({ amount: z.number() }), instructions: 'Read an expense.' })

function app(identify: () => Identity | null = () => owner) {
  let calls = 0
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const answer = say('{"amount": 450}')
  const model = new MockLanguageModelV4({
    doStream: async () => { calls++; await gate; return { stream: new ReadableStream({ start(c) { for (const p of answer.parts) c.enqueue(p as never); c.close() } }) } as never },
  })
  const storage = memoryStorage()
  const teovo = createAssistant({ identify, asUser: () => ({}), tools: [], instructions: 'Help.', storage, models: [model], readers: [reader] })
  const post = (path: string, body: unknown, method = 'POST') => teovo.fetch(new Request(`https://a.test/api/assistant/${path}`, { method, headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }))
  return { teovo, storage, post, release, calls: () => calls }
}

describe('load: what one person can make the server do', () => {
  it('reads only a few things at once per person (a burst would all pass the limits check before any counted)', async () => {
    const a = app()
    const burst = Array.from({ length: 6 }, () => a.post('read/expense', { text: 'spent 450 on milk' }))
    await new Promise((r) => setTimeout(r, 20))
    a.release()
    const statuses = (await Promise.all(burst)).map((r) => r.status).sort()
    expect(statuses).toEqual([200, 200, 429, 429, 429, 429])
    expect(a.calls()).toBe(2)
    // Once those are done, the next one is read.
    expect((await a.post('read/expense', { text: 'spent 50 on eggs' })).status).toBe(200)
  })

  it('renaming a conversation and choosing a reply version go through the same sign-in checks, with a small body', async () => {
    const id = crypto.randomUUID()
    // An identity with no tenant (or the switches' '*') is refused here as everywhere else.
    const bad = app(() => ({ tenantId: '*', userId: 'u1', role: 'owner' }))
    expect((await bad.post(`threads/${id}`, { title: 'x' }, 'PATCH')).status).toBe(401)
    expect((await bad.post(`threads/${id}/messages/m1/version`, { index: 0 })).status).toBe(401)
    // A huge body is refused before it is read into memory.
    const a = app()
    const thread = await a.storage.createThread('shop', 'u1')
    expect((await a.post(`threads/${thread.id}`, { title: 'x'.repeat(10_000) }, 'PATCH')).status).toBe(413)
    expect((await a.post(`threads/${thread.id}/messages/m1/version`, { index: 0, pad: 'x'.repeat(10_000) })).status).toBe(413)
    expect((await a.post(`threads/${thread.id}`, { title: 'Milk prices' }, 'PATCH')).status).toBe(200)
  })
})
