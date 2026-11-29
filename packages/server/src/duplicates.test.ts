import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant, type AssistantConfig } from './assistant'
import { memoryStorage } from './storage'
import { callTool, say, scriptedModel, type Step } from './testing'
import { defineTool, type Identity } from './tools'

const nisha: Identity = { tenantId: 'shop', userId: 'nisha', role: 'owner' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function app(steps: Step[], extra: Partial<AssistantConfig> = {}, slow?: Promise<void>) {
  const storage = memoryStorage()
  const model = scriptedModel(steps)
  const teovo = createAssistant({
    identify: () => nisha, asUser: () => null, instructions: 'Help.', storage, models: [model],
    tools: [defineTool({ name: 'add_up', kind: 'read', description: 'a', input: z.object({}), run: async () => { await slow; return { total: 250 } } })],
    ...extra,
  })
  const send = (threadId: string, id: string, text: string, again = false) =>
    teovo.fetch(new Request('https://a.test/chat', { method: 'POST', body: JSON.stringify({ threadId, ...(again ? { again: true } : {}), message: { id, role: 'user', parts: [{ type: 'text', text }] } }) }))
  const words = (body: string) => body.split('\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6))).filter((c) => c.type === 'text-delta').map((c) => c.delta).join('')
  return { teovo, storage, model, send, words }
}

describe('the same message sent twice by accident', () => {
  it('after its reply: gets that reply again, with no new reply and nothing counted again', async () => {
    const a = app([say('Riya owes ₹880.'), say('Should never be written.')])
    const thread = (await a.storage.createThread('shop', 'nisha')).id
    await (await a.send(thread, 'q1', 'who owes?')).text()
    const again = await a.send(thread, 'q1', 'who owes?')
    expect(again.headers.get('x-teovo-duplicate')).toBe('1')
    expect(a.words(await again.text())).toBe('Riya owes ₹880.')
    expect(a.model.doStreamCalls).toHaveLength(1)
    expect(a.storage.runs.size).toBe(1)
    expect(a.storage.usageRows.filter((r) => r.unit === 'messages')).toHaveLength(1)
    expect((await a.storage.listMessages(thread)).map((m) => m.role)).toEqual(['user', 'assistant'])
  })

  it('while its reply is being written: waits for that reply instead of starting another', async () => {
    let open!: () => void
    const slow = new Promise<void>((r) => { open = r })
    const a = app([callTool('add_up', {}), say('The total is ₹250.')], {}, slow)
    const thread = (await a.storage.createThread('shop', 'nisha')).id
    const first = a.send(thread, 'q1', 'add it up')
    await sleep(50)
    const second = a.send(thread, 'q1', 'add it up')
    await sleep(50)
    open()
    expect(a.words(await (await first).text())).toBe('The total is ₹250.')
    expect(a.words(await (await second).text())).toBe('The total is ₹250.')
    expect(a.model.doStreamCalls).toHaveLength(2)   // one reply: a tool step and the answer
    expect((await a.storage.listMessages(thread)).map((m) => m.role)).toEqual(['user', 'assistant'])
  })

  it('with long runs: reads the reply being written, live', async () => {
    let open!: () => void
    const slow = new Promise<void>((r) => { open = r })
    const a = app([callTool('add_up', {}), say('The total is ₹250.')], { runs: { asUser: () => null, heartbeatMs: 10, pollMs: 10, flushMs: 5 } }, slow)
    const thread = (await a.storage.createThread('shop', 'nisha')).id
    const first = a.send(thread, 'q1', 'add it up')
    await sleep(50)
    const second = a.send(thread, 'q1', 'add it up')
    await sleep(30)
    open()
    expect(a.words(await (await second).text())).toBe('The total is ₹250.')
    await (await first).text()
    expect(a.storage.runs.size).toBe(1)
  })

  it('Try again (again: true) still writes a new reply; different words are still an edit', async () => {
    const a = app([say('First.'), say('Second.'), say('About yesterday.')])
    const thread = (await a.storage.createThread('shop', 'nisha')).id
    await (await a.send(thread, 'q1', 'sales?')).text()
    expect(a.words(await (await a.send(thread, 'q1', 'sales?', true)).text())).toBe('Second.')
    expect(a.words(await (await a.send(thread, 'q1', 'sales yesterday?')).text())).toBe('About yesterday.')
    expect(a.model.doStreamCalls).toHaveLength(3)
  })

  it('a message that never got a reply is sent again for real', async () => {
    const a = app([say('Now answered.')])
    const thread = (await a.storage.createThread('shop', 'nisha')).id
    await a.storage.saveMessages(thread, [{ id: 'q1', role: 'user', parts: [{ type: 'text', text: 'hello' }] }])
    expect(a.words(await (await a.send(thread, 'q1', 'hello')).text())).toBe('Now answered.')
  })
})
