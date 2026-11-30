import { describe, expect, it } from 'vitest'
import { createAssistant } from './assistant'
import { dashboard, type DashboardRows } from './dashboard'
import { memoryStorage } from './storage'
import { chat, say, scriptedModel } from './testing'
import type { Identity } from './tools'

const now = new Date('2026-11-28T18:00:00Z')   // 11:30 pm in India
const rows: DashboardRows = {
  runs: [
    { id: 'r1', userId: 'nisha', status: 'done', startedAt: '2026-11-28T17:00:00Z', question: 'Who owes money?', rating: 1 },
    { id: 'r2', userId: 'ravi', status: 'failed', startedAt: '2026-11-28T10:00:00Z', question: 'who owes money', rating: -1, ratingNote: 'It gave up' },
    { id: 'r3', userId: 'nisha', status: 'done', startedAt: '2026-11-26T05:00:00Z', question: 'What sold best?' },
    { id: 'r4', userId: 'nisha', status: 'done', startedAt: '2026-11-01T05:00:00Z', question: 'Too old' },
  ],
  usage: [
    { model: 'flash', unit: 'input_tokens', amount: 1000, at: '2026-11-28T17:00:00Z' },
    { model: 'flash', unit: 'output_tokens', amount: 200, at: '2026-11-28T17:00:00Z' },
    { model: 'lite', unit: 'input_tokens', amount: 50, at: '2026-11-26T05:00:00Z' },
    { model: 'flash', unit: 'messages', amount: 1, at: '2026-11-28T17:00:00Z' },
  ],
  cardEvents: [{ event: 'proposed' }, { event: 'proposed' }, { event: 'confirmed' }, { event: 'undone' }],
  misses: [{ tenantId: 'shop', userId: 'ravi', question: 'Book a delivery van', reason: 'No tool for deliveries' }],
}

describe('dashboard', () => {
  it('adds up replies, people, tokens per model and per day, questions asked more than once, ratings and cards', () => {
    const d = dashboard(rows, { days: 7, timeZone: 'Asia/Kolkata', now })
    expect(d.totals).toEqual({ replies: 4, failed: 1, stopped: 0, people: 2, inputTokens: 1050, cachedInputTokens: 0, outputTokens: 200, neurons: 0 })
    expect(d.days).toHaveLength(7)
    expect(d.days.at(-1)).toEqual({ day: '2026-11-28', replies: 2, failed: 1, people: 2, tokens: 1200 })
    expect(d.days.find((x) => x.day === '2026-11-26')).toMatchObject({ replies: 1, tokens: 50 })
    expect(d.models.map((m) => m.model)).toEqual(['flash', 'lite'])
    expect(d.questions).toEqual([{ text: 'Who owes money?', count: 2 }])   // same words, any case, without the ?
    expect(d.ratings).toMatchObject({ up: 1, down: 1, notes: [{ runId: 'r2', note: 'It gave up', question: 'who owes money' }] })
    expect(d.cards).toEqual({ proposed: 2, confirmed: 1, skipped: 0, undone: 1, expired: 0 })
    expect(d.misses).toHaveLength(1)
  })

  it('GET …/dashboard: admins only, from the tenant\'s own runs', async () => {
    let who: Identity = { tenantId: 'shop', userId: 'nisha', role: 'owner' }
    const storage = memoryStorage()
    const teovo = createAssistant({ identify: () => who, asUser: () => null, instructions: 'Help.', storage, tools: [], models: [scriptedModel([say('Riya owes ₹880.'), say('Riya owes ₹880.')])] })
    await chat(teovo, 'who owes money?')
    await chat(teovo, 'Who owes money')
    const res = await teovo.fetch(new Request('https://a.test/dashboard?days=7'))
    const { dashboard: d } = (await res.json()) as { dashboard: ReturnType<typeof dashboard> }
    expect(d.totals).toMatchObject({ replies: 2, people: 1 })
    expect(d.questions).toEqual([{ text: 'Who owes money', count: 2 }])   // worded as most recently asked
    who = { ...who, userId: 'ravi', role: 'staff' }
    expect((await teovo.fetch(new Request('https://a.test/dashboard'))).status).toBe(403)
    who = { tenantId: 'other', userId: 'x', role: 'owner' }
    expect(((await (await teovo.fetch(new Request('https://a.test/dashboard'))).json()) as { dashboard: { totals: { replies: number } } }).dashboard.totals.replies).toBe(0)
  })
})
