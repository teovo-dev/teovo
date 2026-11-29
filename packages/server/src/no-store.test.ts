import { describe, expect, it } from 'vitest'
import { createAssistant } from './assistant'
import { memoryStorage } from './storage'
import type { Identity } from './tools'
import { say, scriptedModel } from './testing'

describe('no CDN or proxy keeps a copy of anyone\'s conversation', () => {
  it('every API answer says private, no-store: the chat stream, lists, polls, errors', async () => {
    const storage = memoryStorage()
    const teovo = createAssistant({
      identify: (): Identity => ({ tenantId: 'site', userId: 'asha', role: 'owner' }), asUser: () => null, instructions: 'Help.',
      storage, models: [scriptedModel([say('Hi.'), say('Again.')])], runs: { asUser: () => null, heartbeatMs: 10, pollMs: 10 }, tools: [],
    })
    const send = (body: object) => teovo.fetch(new Request('https://a.test/chat', { method: 'POST', body: JSON.stringify({ message: { id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: 'hi' }] }, ...body }) }))
    const stream = await send({})
    await stream.text()
    const thread = stream.headers.get('x-teovo-thread')!
    const queued = await send({ threadId: thread, transport: 'poll' })
    const { runId } = (await queued.json()) as { runId: string }
    const answers = [
      stream, queued,
      await teovo.fetch(new Request(`https://a.test/runs/${runId}/poll`)),
      await teovo.fetch(new Request('https://a.test/threads')),
      await teovo.fetch(new Request(`https://a.test/threads/${thread}`)),
      await teovo.fetch(new Request('https://a.test/policy')),
      await teovo.fetch(new Request('https://a.test/nowhere')),
    ]
    for (const r of answers) expect(r.headers.get('cache-control'), r.url).toBe('private, no-store')
  })
})
