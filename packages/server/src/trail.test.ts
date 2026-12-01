import { callTool, chat, say, scriptedModel, type Step } from '@teovo/server/testing'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant } from './assistant'
import { memoryStorage } from './storage'
import { defineTool, type Identity } from './tools'
import { appendTrail, memoryTrail, verifyTrail } from './trail'

const entry = (n: number) => ({ tenantId: 't', actor: { userId: 'u', role: 'owner', kind: 'user' as const }, action: 'settings.changed' as const, summary: `change ${n}`, details: { n } })

describe('the chain', () => {
  it('links entries in order and checks out', async () => {
    const t = memoryTrail()
    for (let i = 1; i <= 5; i++) await appendTrail(t, entry(i))
    expect(t.entries.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5])
    expect(t.entries[1]!.prevHash).toBe(t.entries[0]!.hash)
    expect(await verifyTrail(t, 't')).toEqual({ ok: true, checked: 5 })
  })

  it('finds an edited, removed or re-ordered entry', async () => {
    const make = async () => { const t = memoryTrail(); for (let i = 1; i <= 4; i++) await appendTrail(t, entry(i)); return t }
    const edited = await make(); edited.entries[1]!.summary = 'nothing to see'
    expect((await verifyTrail(edited, 't')).broken).toEqual({ seq: 2, reason: 'its summary or details were changed' })
    const actor = await make(); actor.entries[2]!.actor.userId = 'someone-else'
    expect((await verifyTrail(actor, 't')).broken).toEqual({ seq: 3, reason: 'it was changed after it was written' })
    const removed = await make(); removed.entries.splice(1, 1)
    expect((await verifyTrail(removed, 't')).broken?.seq).toBe(3)
    const rehashed = await make(); rehashed.entries[1]!.details = { n: 99 }; rehashed.entries[1]!.contentHash = 'x'
    expect((await verifyTrail(rehashed, 't')).ok).toBe(false)
  })

  it('keeps the chain whole when a person\'s summaries and details are erased', async () => {
    const t = memoryTrail()
    for (let i = 1; i <= 3; i++) await appendTrail(t, entry(i))
    expect(await t.eraseAudit('t', 'u')).toBe(3)
    expect(t.entries.every((e) => e.summary === '' && !e.details && e.erasedAt)).toBe(true)
    expect((await verifyTrail(t, 't')).ok).toBe(true)
  })

  it('after the oldest entries are pruned, checks from the first one kept and says where that is', async () => {
    const t = memoryTrail()
    for (let i = 1; i <= 5; i++) await appendTrail(t, entry(i))
    t.entries.splice(0, 2)
    expect(await verifyTrail(t, 't')).toEqual({ ok: true, checked: 3, startsAt: 3 })
    t.entries.splice(1, 1)   // a gap after that is still found
    expect((await verifyTrail(t, 't')).broken).toEqual({ seq: 5, reason: 'entry 4 is missing' })
  })

  it('two servers adding at once both land, one after the other', async () => {
    const t = memoryTrail()
    await Promise.all(Array.from({ length: 10 }, (_, i) => appendTrail(t, entry(i))))
    expect(t.entries.map((e) => e.seq).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect((await verifyTrail(t, 't')).ok).toBe(true)
  })
})

describe('what the assistant records', () => {
  function app(steps: Step[], extra: Record<string, unknown> = {}) {
    let who: Identity = { tenantId: 't', userId: 'nisha', role: 'owner' }
    const storage = memoryStorage()
    const sent: string[] = []
    const teovo = createAssistant({
      identify: () => who, asUser: () => null, instructions: 'Help.', storage, models: [scriptedModel(steps)],
      redact: { patterns: ['phone'] },
      audit: { ip: (req) => req.headers.get('x-test-ip'), send: (e) => { sent.push(e.action) } },
      tools: [
        defineTool({ name: 'refund', kind: 'propose', description: 'r', input: z.object({ amount: z.number() }),
          run: ({ amount }) => ({ kind: 'refund', title: `Refund ₹${amount}`, before: { paid: 500 }, after: { paid: 500 - amount }, payload: { amount, phone: '98765 43210' } }) }),
        defineTool({ name: 'tag', kind: 'propose', description: 't', input: z.object({}), run: () => ({ kind: 'tag', title: 'Tag as VIP', payload: {} }) }),
      ],
      cards: {
        refund: { roles: ['owner'], apply: () => ({ undo: {} }), undo: () => {} },
        tag: { risk: 'low', apply: () => ({ undo: {} }), undo: () => {} },
      },
      ...extra,
    })
    const call = (path: string, init: RequestInit = {}) => teovo.fetch(new Request(`https://a.test${path}`, { ...init, headers: { 'x-test-ip': '203.0.113.9', 'user-agent': 'Test browser', ...(init.headers as object) } }))
    return { teovo, storage, sent, call, as: (i: Identity) => { who = i } }
  }
  const actions = (s: ReturnType<typeof memoryStorage>) => s.auditEntries.map((e) => e.action)

  it('records a change from card to confirm with who, where, the change itself (redacted) and the run', async () => {
    const a = app([callTool('refund', { amount: 200 }), say('Ready.')])
    const r = await chat(a.teovo, 'refund 200')
    expect((await a.call(`/cards/${r.cards[0]!.id}/confirm`, { method: 'POST', body: '{}' })).status).toBe(200)
    expect(actions(a.storage)).toEqual(['card.proposed', 'card.confirmed'])
    const confirmed = a.storage.auditEntries[1]!
    expect(confirmed).toMatchObject({
      actor: { userId: 'nisha', role: 'owner', kind: 'user' }, target: { type: 'card', id: r.cards[0]!.id }, summary: 'Refund ₹200',
      request: { ip: '203.0.113.9', userAgent: 'Test browser' },
      details: { kind: 'refund', before: { paid: 500 }, after: { paid: 300 }, payload: { amount: 200, phone: '[phone]' } },
    })
    expect(confirmed.runId).toBeTruthy()
    expect(a.sent).toEqual(['card.proposed', 'card.confirmed'])
  })

  it('tells a change applied at once from one a person confirmed, and records a refused confirm', async () => {
    const a = app([callTool('tag', {}), say('Done.'), callTool('refund', { amount: 50 }), say('Ready.')])
    await chat(a.teovo, 'tag them')
    expect(actions(a.storage)).toEqual(['card.proposed', 'card.applied_at_once'])
    const r = await chat(a.teovo, 'refund 50')
    a.as({ tenantId: 't', userId: 'nisha', role: 'staff' })
    expect((await a.call(`/cards/${r.cards[0]!.id}/confirm`, { method: 'POST', body: '{}' })).status).toBe(403)
    expect(a.storage.auditEntries.at(-1)).toMatchObject({ action: 'card.refused', actor: { role: 'staff' }, details: { decision: 'confirm', status: 403 } })
  })

  it('an unknown decision is refused, not taken as undo', async () => {
    const a = app([callTool('refund', { amount: 20 }), say('Ready.')])
    const r = await chat(a.teovo, 'refund 20')
    await a.call(`/cards/${r.cards[0]!.id}/confirm`, { method: 'POST', body: '{}' })
    const res = await a.call(`/cards/${r.cards[0]!.id}/CONFIRM`, { method: 'POST', body: '{}' })
    expect(res.status).toBe(409)   // read as confirm (already decided), never as undo
    expect((await a.storage.getCard('t', 'nisha', r.cards[0]!.id))!.status).toBe('confirmed')
  })

  it('records admin actions, and admin pages refused to others', async () => {
    const a = app([])
    await a.call('/settings', { method: 'PUT', body: JSON.stringify({ enabled: true, instructions: 'Be brief.' }) })
    await a.call('/audit')
    a.as({ tenantId: 't', userId: 'ravi', role: 'staff' })
    expect((await a.call('/runs')).status).toBe(403)
    expect(actions(a.storage)).toEqual(['settings.changed', 'audit.viewed', 'access.denied'])
    expect(a.storage.auditEntries[0]!.details).toMatchObject({ changed: ['instructions'] })
    expect(a.storage.auditEntries[2]).toMatchObject({ actor: { userId: 'ravi', role: 'staff' }, target: { type: 'route', id: 'runs' } })
    // Refused a hundred times in a row: on the record once a minute, so the trail can't be flooded.
    for (let i = 0; i < 100; i++) await a.call('/runs')
    await a.call('/dashboard')
    expect(actions(a.storage)).toEqual(['settings.changed', 'audit.viewed', 'access.denied', 'access.denied'])
    expect(a.storage.auditEntries[3]).toMatchObject({ target: { id: 'dashboard' } })
  })

  it("a person's wipe erases what the trail says about them, keeps that it happened, and records the wipe", async () => {
    const a = app([callTool('refund', { amount: 200 }), say('Ready.')])
    const r = await chat(a.teovo, 'refund 200')
    await a.call(`/cards/${r.cards[0]!.id}/confirm`, { method: 'POST', body: '{}' })
    await a.call('/wipe', { method: 'POST', body: JSON.stringify({ scope: 'me' }) })
    expect(actions(a.storage)).toEqual(['card.proposed', 'card.confirmed', 'data.wiped'])
    expect(a.storage.auditEntries[1]).toMatchObject({ summary: '', actor: { userId: 'nisha' } })
    expect(a.storage.auditEntries[1]!.details).toBeUndefined()
    expect(a.storage.auditEntries[2]).toMatchObject({ action: 'data.wiped', details: { auditEntriesErased: 2 } })
    const check = await (await a.call('/audit/verify')).json() as { check: { ok: boolean; checked: number } }
    expect(check.check).toEqual({ ok: true, checked: 3 })
  })

  it('GET …/audit pages through the trail, newest first, filtered by person or action', async () => {
    const a = app([callTool('refund', { amount: 1 }), say('Ready.')])
    await chat(a.teovo, 'refund 1')
    await a.call('/settings', { method: 'PUT', body: JSON.stringify({ enabled: true }) })
    const body = await (await a.call('/audit?action=card.proposed')).json() as { entries: { action: string }[] }
    expect(body.entries.map((e) => e.action)).toEqual(['card.proposed'])
  })
})
