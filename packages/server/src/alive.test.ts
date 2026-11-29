import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant } from './assistant'
import { memoryStorage } from './storage'
import { callTool, say, scriptedModel } from './testing'
import { defineTool, type Identity } from './tools'

const asha: Identity = { tenantId: 'site', userId: 'asha', role: 'owner' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('a reply that goes quiet for a while (a long tool, a wait in the queue)', () => {
  it('keeps saying it is still going, so the panel does not take it for a lost connection', async () => {
    const storage = memoryStorage()
    const teovo = createAssistant({
      identify: () => asha, asUser: () => null, instructions: 'Help.', storage, models: [scriptedModel([callTool('crawl', {}), say('Crawled 40 pages.')])],
      tools: [defineTool({ name: 'crawl', kind: 'read', description: 'Crawls the site', input: z.object({}), run: async () => { await sleep(200); return { pages: 40 } } })],
      runs: { asUser: () => null, heartbeatMs: 10, pollMs: 10, flushMs: 5, aliveMs: 30 },
    })
    const res = await teovo.fetch(new Request('https://a.test/chat', { method: 'POST', body: JSON.stringify({ message: { id: 'q1', role: 'user', parts: [{ type: 'text', text: 'crawl my site' }] } }) }))
    const chunks = (await res.text()).split('\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)) as { type: string; transient?: boolean })
    const alive = chunks.filter((c) => c.type === 'data-alive')
    expect(alive.length).toBeGreaterThanOrEqual(3)   // ~200 ms of tool at one every 30 ms
    expect(alive.every((c) => c.transient)).toBe(true)
    const saved = (await storage.listMessages(res.headers.get('x-teovo-thread')!)).at(-1)!
    expect(saved.parts.some((p) => p.type === 'data-alive')).toBe(false)
  })
})
