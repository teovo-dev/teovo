// Permissions on the change itself: rules (allow), a second person (approval), and admin powers split by role.
import { callTool, chat, say, scriptedModel, type Step } from '@teovo/server/testing'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant, type AssistantConfig } from './assistant'
import type { CardApplier } from './cards'
import { memoryStorage } from './storage'
import { defineTool, type Identity } from './tools'

const nisha: Identity = { tenantId: 't', userId: 'nisha', role: 'staff' }
const ravi: Identity = { tenantId: 't', userId: 'ravi', role: 'owner' }
const asha: Identity = { tenantId: 't', userId: 'asha', role: 'owner' }

function app(steps: Step[], cards: Record<string, Partial<CardApplier<any, Identity>>>, extra: Partial<AssistantConfig> = {}) {
  let who: Identity = nisha
  const storage = memoryStorage()
  const applied: { amount: number; by: string }[] = []
  const teovo = createAssistant<Identity>({
    identify: () => who, asUser: (i) => i, instructions: 'Help.', storage, models: [scriptedModel(steps)],
    tools: [defineTool({ name: 'refund', kind: 'propose', description: 'Refund', input: z.object({ amount: z.number() }),
      run: ({ amount }) => ({ kind: 'refund', title: `Refund ₹${amount}`, payload: { amount } }) })],
    cards: Object.fromEntries(Object.entries(cards ?? {}).map(([k, h]) => [k, { apply: (p: { amount: number }, ctx: { db: Identity }) => { applied.push({ amount: p.amount, by: ctx.db.userId }); return { undo: {} } }, undo: () => {}, ...h }])) as AssistantConfig['cards'],
    ...extra,
  } as AssistantConfig<Identity>)
  const post = (path: string) => teovo.fetch(new Request(`https://a.test${path}`, { method: 'POST', body: '{}' }))
  const get = (path: string) => teovo.fetch(new Request(`https://a.test${path}`))
  return { teovo, storage, applied, post, get, as: (i: Identity) => { who = i } }
}
const overFiveHundred = (p: { amount: number }, ctx: { identity: Identity }) => p.amount <= 500 || ctx.identity.role === 'owner' || 'Refunds over ₹500 need an owner.'

describe('rules on the change itself', () => {
  it('a rule refuses what it says no to, with its sentence, and allows the rest', async () => {
    const a = app([callTool('refund', { amount: 900 }), say('Ready.'), callTool('refund', { amount: 200 }), say('Ready.')], { refund: { allow: overFiveHundred } })
    const big = await chat(a.teovo, 'refund 900')
    const res = await a.post(`/cards/${big.cards[0]!.id}/confirm`)
    expect(res.status).toBe(403)
    expect(((await res.json()) as { error: string }).error).toBe('Refunds over ₹500 need an owner.')
    const small = await chat(a.teovo, 'refund 200', { threadId: big.threadId! })
    expect((await a.post(`/cards/${small.cards[0]!.id}/confirm`)).status).toBe(200)
    expect(a.applied).toEqual([{ amount: 200, by: 'nisha' }])
  })
})

describe('approval by a second person', () => {
  const cards = { refund: { allow: overFiveHundred, approval: { roles: ['owner'] } } }

  it('a change the rule refuses goes to an approver, who applies it as themselves', async () => {
    const a = app([callTool('refund', { amount: 900 }), say('Ready.')], cards)
    const r = await chat(a.teovo, 'refund 900')
    const asked = await a.post(`/cards/${r.cards[0]!.id}/confirm`)
    expect(((await asked.json()) as { card: { status: string } }).card.status).toBe('waiting_for_approval')
    expect(a.applied).toEqual([])
    expect((await a.post(`/cards/${r.cards[0]!.id}/approve`)).status).toBe(403)   // staff can't approve
    a.as(ravi)
    const list = (await (await a.get('/approvals')).json()) as { approvals: { id: string; requestedBy: string }[] }
    expect(list.approvals.map((c) => [c.id, c.requestedBy])).toEqual([[r.cards[0]!.id, 'nisha']])
    expect((await a.post(`/cards/${r.cards[0]!.id}/approve`)).status).toBe(200)
    expect(a.applied).toEqual([{ amount: 900, by: 'ravi' }])
    expect(a.storage.auditEntries.map((e) => [e.action, e.actor.userId])).toEqual([
      ['card.proposed', 'nisha'], ['card.approval_requested', 'nisha'], ['card.refused', 'nisha'], ['card.approved', 'ravi'],
    ])
    expect((await a.post(`/cards/${r.cards[0]!.id}/approve`)).status).toBe(409)   // once
  })

  it('four eyes: every change of the kind waits, and nobody approves their own', async () => {
    const a = app([callTool('refund', { amount: 50 }), say('Ready.')], { refund: { approval: { roles: ['owner'], always: true } } })
    a.as(ravi)
    const r = await chat(a.teovo, 'refund 50')
    await a.post(`/cards/${r.cards[0]!.id}/confirm`)
    expect((await a.post(`/cards/${r.cards[0]!.id}/approve`)).status).toBe(403)
    expect(((await (await a.get('/approvals')).json()) as { approvals: unknown[] }).approvals).toEqual([])
    a.as(asha)
    expect((await a.post(`/cards/${r.cards[0]!.id}/approve`)).status).toBe(200)
    expect(a.applied).toEqual([{ amount: 50, by: 'asha' }])
  })

  it('a rejected request changes nothing; an old one expires; a switched-off assistant approves nothing', async () => {
    const a = app([callTool('refund', { amount: 900 }), say('Ready.')], cards)
    const r1 = await chat(a.teovo, 'refund 900')
    await a.post(`/cards/${r1.cards[0]!.id}/confirm`)
    a.as(ravi)
    expect((await a.post(`/cards/${r1.cards[0]!.id}/reject`)).status).toBe(200)
    expect(a.applied).toEqual([])
    const old = app([callTool('refund', { amount: 800 }), say('Ready.')], { refund: { allow: overFiveHundred, approval: { roles: ['owner'], ttlMs: 1 } } })
    const r2 = await chat(old.teovo, 'refund 800')
    await old.post(`/cards/${r2.cards[0]!.id}/confirm`)
    old.as(ravi)
    await new Promise((res) => setTimeout(res, 10))
    expect((await old.post(`/cards/${r2.cards[0]!.id}/approve`)).status).toBe(410)
    expect(old.applied).toEqual([])
    const b = app([callTool('refund', { amount: 900 }), say('Ready.')], cards)
    const r3 = await chat(b.teovo, 'refund 900')
    await b.post(`/cards/${r3.cards[0]!.id}/confirm`)
    await b.teovo.setSwitches({ enabled: false })
    b.as(ravi)
    expect((await b.post(`/cards/${r3.cards[0]!.id}/approve`)).status).toBe(403)
    expect(b.applied).toEqual([])
  })
})

describe('admin powers', () => {
  it('each power goes to its own roles; the rest fall back to settingsRoles', async () => {
    const a = app([], {}, { powers: { audit: ['owner', 'auditor'], runs: ['owner'] } })
    a.as({ tenantId: 't', userId: 'kim', role: 'auditor' })
    expect((await a.get('/audit')).status).toBe(200)
    expect((await a.get('/runs')).status).toBe(403)
    expect((await a.get('/settings')).status).toBe(403)
    a.as(ravi)
    expect((await a.get('/runs')).status).toBe(200)
  })
})
