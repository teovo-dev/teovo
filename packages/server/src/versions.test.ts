import { describe, expect, it } from 'vitest'
import { createAssistant } from './assistant'
import { memoryStorage } from './storage'
import { say, scriptedModel } from './testing'
import type { Identity } from './tools'

const nisha: Identity = { tenantId: 'shop', userId: 'nisha', role: 'owner' }
const words = (m: { parts: { type: string; text?: string }[] }) => m.parts.filter((p) => p.type === 'text').map((p) => p.text).join('')

function app(replies: string[]) {
  const storage = memoryStorage()
  const model = scriptedModel(replies.map((r) => say(r)))
  const teovo = createAssistant({ identify: () => nisha, asUser: () => null, instructions: 'Help.', storage, tools: [], models: [model] })
  const send = (threadId: string | undefined, id: string, text: string) =>
    teovo.fetch(new Request('https://a.test/chat', { method: 'POST', body: JSON.stringify({ threadId, again: true, message: { id, role: 'user', parts: [{ type: 'text', text }] } }) })).then(async (r) => { await r.text(); return r.headers.get('x-teovo-thread')! })
  return { teovo, storage, model, send }
}

describe('Try again keeps the earlier answers', () => {
  it('keeps up to 4 earlier versions, and switching changes what the conversation goes on from', async () => {
    const a = app(['First try.', 'Second try.', 'Third try.', 'Fine, thanks.'])
    const id = await a.send(undefined, 'q1', 'sales?')
    await a.send(id, 'q1', 'sales?')
    await a.send(id, 'q1', 'sales?')
    let [, reply] = await a.storage.listMessages(id)
    expect(words(reply!)).toBe('Third try.')
    expect((reply!.metadata as { earlier: unknown[] }).earlier.map((v) => words(v as never))).toEqual(['First try.', 'Second try.'])
    // Switch to the first: it becomes the reply; the others are its earlier versions.
    const res = await a.teovo.fetch(new Request(`https://a.test/threads/${id}/messages/${reply!.id}/version`, { method: 'POST', body: JSON.stringify({ index: 0 }) }))
    expect(res.status).toBe(200)
    ;[, reply] = await a.storage.listMessages(id)
    expect(words(reply!)).toBe('First try.')
    expect((reply!.metadata as { version: number }).version).toBe(0)
    // The next question goes on from the chosen version.
    await a.send(id, 'q2', 'thanks')
    expect(JSON.stringify(a.model.doStreamCalls[3]!.prompt)).toContain('First try.')
    expect(JSON.stringify(a.model.doStreamCalls[3]!.prompt)).not.toContain('Third try.')
    // Only the latest reply can be switched now.
    expect((await a.teovo.fetch(new Request(`https://a.test/threads/${id}/messages/${reply!.id}/version`, { method: 'POST', body: JSON.stringify({ index: 1 }) }))).status).toBe(409)
  })

  it('an edited question starts afresh: no earlier versions', async () => {
    const a = app(['Answer one.', 'Answer two.'])
    const id = await a.send(undefined, 'q1', 'sales today?')
    await a.send(id, 'q1', 'sales yesterday?')
    const [, reply] = await a.storage.listMessages(id)
    expect(words(reply!)).toBe('Answer two.')
    expect((reply!.metadata as { earlier?: unknown }).earlier).toBeUndefined()
  })

})
