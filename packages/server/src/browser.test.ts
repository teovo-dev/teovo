import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant } from './assistant'
import { memoryStorage } from './storage'
import { callTool, say, scriptedModel } from './testing'
import { browserTool, type Identity } from './tools'

const nisha: Identity = { tenantId: 'shop', userId: 'nisha', role: 'owner' }

function app(timeoutMs = 2000, runs?: object) {
  let who = nisha
  const model = scriptedModel([callTool('read_outline', {}), say('Done.')])
  const teovo = createAssistant({
    identify: () => who, asUser: () => null, instructions: 'Help.', storage: memoryStorage(), models: [model],
    tools: [browserTool({ name: 'read_outline', description: 'Headings', input: z.object({}), timeoutMs })],
    ...(runs ? { runs } : {}),
  })
  return { teovo, model, as: (i: Identity) => { who = i } }
}
const start = (teovo: ReturnType<typeof createAssistant>) => teovo.fetch(new Request('https://a.test/chat', { method: 'POST', body: JSON.stringify({ message: { id: 'm', role: 'user', parts: [{ type: 'text', text: 'outline?' }] }, browserTools: ['read_outline'] }) }))

/** Read the stream until the browser call arrives; the rest is read later. */
async function callFrom(res: Response) {
  const reader = res.body!.getReader()
  let text = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) throw new Error('no browser call')
    text += new TextDecoder().decode(value)
    const m = /data: (\{"type":"data-browser-call".*?\})\n/.exec(text)
    if (m) return { call: JSON.parse(m[1]!).data as { runId: string; callId: string }, rest: async () => { for (;;) { const r = await reader.read(); if (r.done) return text; text += new TextDecoder().decode(r.value) } } }
  }
}

describe('browser tools', () => {
  it('only the person who asked can answer; then the reply goes on', async () => {
    const a = app()
    const { call, rest } = await callFrom(await start(a.teovo))
    const answer = (body: unknown) => a.teovo.fetch(new Request(`https://a.test/runs/${call.runId}/browser/${call.callId}`, { method: 'POST', body: JSON.stringify(body) }))
    a.as({ ...nisha, userId: 'ravi' })
    expect((await answer({ output: ['Hacked'] })).status).toBe(404)
    a.as(nisha)
    expect((await answer({ output: ['Opening hours', 'Prices'] })).status).toBe(200)
    expect(await rest()).toContain('Done.')
    expect(JSON.stringify(a.model.doStreamCalls[1]!.prompt)).toContain('Prices')
    expect((await answer({ output: [] })).status).toBe(404)   // answered once
  })

  it('works with long runs too: the screen\'s tools go along with the queued reply', async () => {
    const a = app(2000, { asUser: () => null, pollMs: 5, flushMs: 5 })
    const { call, rest } = await callFrom(await start(a.teovo))
    expect((await a.teovo.fetch(new Request(`https://a.test/runs/${call.runId}/browser/${call.callId}`, { method: 'POST', body: JSON.stringify({ output: ['Prices'] }) }))).status).toBe(200)
    expect(await rest()).toContain('Done.')
  })

  it('a screen that never answers: the model is told, and the reply still ends', async () => {
    const a = app(50)
    const { rest } = await callFrom(await start(a.teovo))
    expect(await rest()).toContain('Done.')
    expect(JSON.stringify(a.model.doStreamCalls[1]!.prompt)).toContain('The screen did not answer in time')
  })
})
