// The audit's endpoint findings (EP-2, EP-5, EP-6, EP-7), each now handled.
import { callTool, chat, say, scriptedModel, type Step } from '@teovo/server/testing'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant, type AssistantConfig } from './assistant'
import { memoryStorage } from './storage'
import { defineTool, type Identity } from './tools'

function app(steps: Step[] = [], extra: Partial<AssistantConfig> = {}) {
  let who: Identity | null = { tenantId: 't', userId: 'nisha', role: 'owner' }
  const storage = memoryStorage()
  const errors: unknown[] = []
  const teovo = createAssistant({
    identify: () => who, asUser: () => null, instructions: 'Help.', storage, models: [scriptedModel(steps)],
    redact: { patterns: ['phone'] }, on: { error: (e) => { errors.push(e) } },
    tools: [defineTool({ name: 'remind', kind: 'propose', description: 'Remind', input: z.object({ phone: z.string() }),
      run: ({ phone }) => ({ kind: 'remind', title: 'Send a reminder', payload: { phone } }) })],
    cards: { remind: { apply: () => ({ undo: {} }), undo: () => {} } },
    ...extra,
  })
  const send = (path: string, init: RequestInit = {}) => teovo.fetch(new Request(`https://a.test${path}`, init))
  return { teovo, storage, errors, send, as: (i: Identity | null) => { who = i } }
}

describe('endpoints', () => {
  it("EP-2: the run log keeps personal details out of tool inputs and cards' payloads; the card keeps them", async () => {
    const a = app([callTool('remind', { phone: '+91 98765 43210' }), say('Ready.')])
    await chat(a.teovo, 'remind Riya on +91 98765 43210')
    const logged = JSON.stringify(a.storage.steps)
    expect(logged).not.toContain('98765')
    expect(logged).toContain('[phone]')
    expect(JSON.stringify([...a.storage.cards.values()][0]!.payload)).toContain('98765 43210')
  })

  it("EP-5: an identity in tenant '*' (where the switches for everyone live) is refused", async () => {
    const a = app()
    a.as({ tenantId: '*', userId: 'x', role: 'owner' })
    expect((await a.send('/settings', { method: 'PUT', body: JSON.stringify({ enabled: false }) })).status).toBe(401)
    expect(await a.storage.tenantSettings('*')).toBeNull()
  })

  it('EP-6: bad input gets a 400, never an exception', async () => {
    const a = app()
    expect((await a.send(`/threads/${crypto.randomUUID()}/views/%E0%A4%A/submit`, { method: 'POST', body: '{}' })).status).toBe(400)
    expect((await a.send(`/runs/${crypto.randomUUID()}/browser/%ZZ`, { method: 'POST', body: '{}' })).status).toBe(400)
    const bad = (parts: unknown, id: unknown = 'm') => a.send('/chat', { method: 'POST', body: JSON.stringify({ message: { id, role: 'user', parts } }) })
    expect((await bad([{ type: 'text', text: 5 }])).status).toBe(400)
    expect((await bad([{ type: 'text', text: 'hi' }], { not: 'a string' })).status).toBe(400)
    expect((await bad([null])).status).toBe(400)
  })

  it('EP-6: an unexpected failure is a plain sentence, with the details only for on.error', async () => {
    const a = app([], { identify: () => { throw new Error('connection to db-internal.corp:5432 refused') } })
    const res = await a.send('/threads')
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain('db-internal')
    expect(String(a.errors[0])).toContain('db-internal')
  })

  it('EP-7: a message too long, or a body too large however it is sent, is refused before anything is read', async () => {
    const a = app([say('ok')], { maxRequestBytes: 10_000 })
    const text = (t: string) => a.send('/chat', { method: 'POST', body: JSON.stringify({ message: { id: 'm', role: 'user', parts: [{ type: 'text', text: t }] } }) })
    expect((await text('x'.repeat(9_000))).status).toBe(200)   // under both limits
    const b = app([say('ok')], { maxMessageChars: 100 })
    expect((await b.send('/chat', { method: 'POST', body: JSON.stringify({ message: { id: 'm', role: 'user', parts: [{ type: 'text', text: 'x'.repeat(101) }] } }) })).status).toBe(400)
    expect((await text('x'.repeat(20_000))).status).toBe(413)
    // A streamed body with no length header is counted as it arrives.
    const stream = new ReadableStream({ start(c) { for (let i = 0; i < 20; i++) c.enqueue(new TextEncoder().encode('x'.repeat(1000))); c.close() } })
    const res = await a.teovo.fetch(new Request('https://a.test/chat', { method: 'POST', body: stream, duplex: 'half' } as RequestInit))
    expect(res.status).toBe(413)
  })
})
