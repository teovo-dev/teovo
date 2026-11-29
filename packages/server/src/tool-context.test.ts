import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant } from './assistant'
import { memoryStorage } from './storage'
import { callTool, chat, say, scriptedModel } from './testing'
import { defineTool, type Identity, type ToolContext } from './tools'

const asha: Identity = { tenantId: 'site', userId: 'asha', role: 'owner' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('what a tool and the instructions know about the reply', () => {
  it('a tool gets the run, the conversation and a signal; instructions get the words asked', async () => {
    const storage = memoryStorage()
    let seen: ToolContext | undefined
    const asked: { text: string; runId: string; threadId: string }[] = []
    const teovo = createAssistant({
      identify: () => asha, asUser: () => null, storage, models: [scriptedModel([callTool('clicks', {}), say('1,240.')])],
      instructions: (c) => { asked.push({ text: c.text, runId: c.runId, threadId: c.threadId }); return 'Help.' },
      tools: [defineTool({ name: 'clicks', kind: 'read', description: 'c', input: z.object({}), run: (_, ctx) => { seen = ctx; return { clicks: 1240 } } })],
    })
    const out = await chat(teovo, 'clicks this week?')
    const run = [...storage.runs.values()][0]!
    expect(seen).toMatchObject({ runId: run.id, threadId: out.threadId })
    expect(seen!.signal).toBeInstanceOf(AbortSignal)
    expect(asked).toEqual([{ text: 'clicks this week?', runId: run.id, threadId: out.threadId }])
  })

  it("Stop aborts the tool's signal, so long work stops too", async () => {
    const storage = memoryStorage()
    let aborted = false
    const teovo = createAssistant({
      identify: () => asha, asUser: () => null, instructions: 'Help.', storage, models: [scriptedModel([callTool('crawl', {}), say('Done.')])],
      runs: { asUser: () => null, heartbeatMs: 10, pollMs: 10, flushMs: 5 },
      tools: [defineTool({ name: 'crawl', kind: 'read', description: 'c', input: z.object({}), run: async (_, ctx) => {
        await new Promise<void>((done) => { ctx.signal!.addEventListener('abort', () => { aborted = true; done() }); setTimeout(done, 3000) })
        return { pages: 0 }
      } })],
    })
    const res = await teovo.fetch(new Request('https://a.test/chat', { method: 'POST', body: JSON.stringify({ message: { id: 'q1', role: 'user', parts: [{ type: 'text', text: 'crawl' }] } }) }))
    const thread = res.headers.get('x-teovo-thread')!
    await sleep(100)
    expect((await teovo.fetch(new Request(`https://a.test/threads/${thread}/stop`, { method: 'POST' }))).status).toBe(200)
    await res.text()
    expect(aborted).toBe(true)
  })
})

describe('what a done-check knows', () => {
  it("each tool's output or error, and the run and conversation", async () => {
    const storage = memoryStorage()
    const got: unknown[] = []
    const teovo = createAssistant({
      identify: () => asha, asUser: () => null, instructions: 'Help.', storage, models: [scriptedModel([callTool('clicks', {}), callTool('gsc', {}), say('1,240 clicks.')])],
      tools: [
        defineTool({ name: 'clicks', kind: 'read', description: 'c', input: z.object({}), run: () => ({ clicks: 1240 }) }),
        defineTool({ name: 'gsc', kind: 'read', description: 'g', input: z.object({}), run: () => { throw new Error('not connected') } }),
      ],
      checks: [{ name: 'figures', check: (r, c) => { got.push({ toolCalls: r.toolCalls, runId: c.runId, threadId: c.threadId }); return null } }],
    })
    const out = await chat(teovo, 'clicks?')
    const run = [...storage.runs.values()][0]!
    expect(got[0]).toMatchObject({
      runId: run.id, threadId: out.threadId,
      toolCalls: [{ name: 'clicks', input: {}, output: { clicks: 1240 } }, { name: 'gsc', input: {}, error: expect.stringContaining('not connected') }],
    })
  })
})
