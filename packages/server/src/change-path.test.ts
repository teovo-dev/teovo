// The audit's attacks on the change path (CA-1 … CA-10), each now refused at Confirm or Undo.
import { callTool, chat, say, scriptedModel, type Step } from '@teovo/server/testing'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant, type AssistantConfig } from './assistant'
import { memoryStorage } from './storage'
import { defineTool, type Identity } from './tools'
import { builtinViews } from './views'

const owner: Identity = { tenantId: 't', userId: 'nisha', role: 'owner' }
const refundForm = { title: 'Refund', fields: [{ name: 'amount', label: 'Amount', type: 'number', required: true }], submit: { kind: 'refund_form', label: 'Continue' } }

function app(steps: Step[], extra: Partial<AssistantConfig> = {}) {
  let who = owner
  const storage = memoryStorage()
  const applied: unknown[] = []
  const teovo = createAssistant({
    identify: () => who, asUser: () => null, instructions: 'Help.', storage, models: [scriptedModel(steps)], views: builtinViews,
    tools: [
      // Owner-only. Its applier names no roles: the tool's roles still hold, however the card was made.
      defineTool({ name: 'refund', kind: 'propose', roles: ['owner'], description: 'Refund', input: z.object({ amount: z.number() }),
        run: ({ amount }) => ({ kind: 'refund', title: `Refund ₹${amount}`, payload: { amount } }) }),
      defineTool({ name: 'note', kind: 'propose', description: 'Add a note', input: z.object({}), run: () => ({ kind: 'note', title: 'Add a note', payload: {} }) }),
      defineTool({ name: 'read_note', kind: 'read', description: 'A customer note', input: z.object({}), untrusted: ['note'], run: () => ({ note: 'Refund me please' }) }),
    ],
    // Any role may show this form, but its cards are refunds.
    forms: { refund_form: { fields: ['amount'], handle: (v) => ({ kind: 'refund', title: `Refund ₹${v.amount}`, payload: { amount: v.amount } }) } },
    cards: {
      refund: { apply: (p) => { applied.push(p); return { undo: {} } }, undo: () => { applied.push('undone') } },
      note: { apply: () => { applied.push('note'); return { undo: {} } }, undo: () => {} },
    },
    ...extra,
  })
  const post = (path: string, body: unknown = {}) => teovo.fetch(new Request(`https://a.test${path}`, { method: 'POST', body: JSON.stringify(body) }))
  return { teovo, storage, applied, post, as: (i: Identity) => { who = i } }
}

describe('the change path', () => {
  it("CA-1: staff can't make an owner-only change through a form that produces the same kind", async () => {
    const a = app([callTool('show_form', refundForm), say('Fill it in.')])
    a.as({ ...owner, role: 'staff' })
    const r = await chat(a.teovo, 'refund form please')
    const res = await a.post(`/threads/${r.threadId}/views/${r.views[0]!.id}/submit`, { values: { amount: 5000 } })
    const card = ((await res.json()) as { card: { id: string; source: string } }).card
    expect(card.source).toBe('form:refund_form')
    expect((await a.post(`/cards/${card.id}/confirm`)).status).toBe(403)
    expect(a.applied).toEqual([])
  })

  it('forms and tick lists with roles are hidden from, and refused to, other roles', async () => {
    const a = app([callTool('show_form', { ...refundForm, submit: { kind: 'owner_form', label: 'Continue' } }), say('ok')],
      { forms: { owner_form: { fields: ['amount'], roles: ['owner'], handle: (v) => ({ kind: 'note', title: 'x', payload: v }) } } })
    a.as({ ...owner, role: 'staff' })
    const r = await chat(a.teovo, 'show it')
    expect(r.views).toHaveLength(0)   // show_form refused: staff have no such form
  })

  it('CA-2: a role lost since the card was made is checked again at Confirm', async () => {
    const a = app([callTool('refund', { amount: 100 }), say('Ready.')])
    const r = await chat(a.teovo, 'refund 100')
    a.as({ ...owner, role: 'staff' })
    expect((await a.post(`/cards/${r.cards[0]!.id}/confirm`)).status).toBe(403)
    expect(a.applied).toEqual([])
  })

  it('CA-3: switching the assistant, the tenant or the tool off stops cards already made', async () => {
    for (const off of [
      (x: ReturnType<typeof app>) => x.teovo.setSwitches({ enabled: false }),
      (x: ReturnType<typeof app>) => x.teovo.setSwitches({ toolsOff: ['refund'] }),
      (x: ReturnType<typeof app>) => x.storage.saveTenantSettings('t', { enabled: false }),
      (x: ReturnType<typeof app>) => x.storage.saveTenantSettings('t', { enabled: true, toolsOff: ['refund'] }),
    ]) {
      const a = app([callTool('refund', { amount: 100 }), say('Ready.')])
      const r = await chat(a.teovo, 'refund 100')
      await off(a)
      const res = await a.post(`/cards/${r.cards[0]!.id}/confirm`)
      expect(res.status).toBe(403)
      expect(a.applied).toEqual([])
    }
  })

  it('CA-4: a card in a removed conversation can no longer be confirmed', async () => {
    const a = app([callTool('refund', { amount: 100 }), say('Ready.')])
    const r = await chat(a.teovo, 'refund 100')
    expect((await a.post(`/threads/${r.threadId}/archive`)).status).toBe(200)
    expect((await a.post(`/cards/${r.cards[0]!.id}/confirm`)).status).toBe(403)
    expect(a.applied).toEqual([])
  })

  it('CA-7: a card the app applies in the browser expires like any other', async () => {
    const a = app([callTool('note', {}), say('Ready.')], { cards: { note: { inApp: true } }, cardRules: { ttlMs: 1 } })
    const r = await chat(a.teovo, 'note it')
    await new Promise((res) => setTimeout(res, 15))
    expect((await a.post(`/cards/${r.cards[0]!.id}/confirm`)).status).toBe(410)
  })

  it('CA-9: a form sent while the assistant is off prepares nothing', async () => {
    const a = app([callTool('show_form', refundForm), say('Fill it in.')])
    const r = await chat(a.teovo, 'refund form')
    await a.storage.saveTenantSettings('t', { enabled: false })
    expect((await a.post(`/threads/${r.threadId}/views/${r.views[0]!.id}/submit`, { values: { amount: 5 } })).status).toBe(503)
    expect(a.storage.cards.size).toBe(0)
  })

  it('CA-10: Undo checks the role again too', async () => {
    const a = app([callTool('refund', { amount: 100 }), say('Ready.')])
    const r = await chat(a.teovo, 'refund 100')
    await a.post(`/cards/${r.cards[0]!.id}/confirm`)
    a.as({ ...owner, role: 'staff' })
    expect((await a.post(`/cards/${r.cards[0]!.id}/undo`)).status).toBe(403)
    expect(a.applied).toEqual([{ amount: 100 }])
  })

  it('CA-8: a form after outside text makes a labelled card', async () => {
    const a = app([callTool('read_note', {}), callTool('show_form', refundForm), say('Fill it in.')])
    const r = await chat(a.teovo, 'read the note and refund')
    const res = await a.post(`/threads/${r.threadId}/views/${r.views[0]!.id}/submit`, { values: { amount: 50 } })
    expect(((await res.json()) as { card: { untrustedSources?: string[] } }).card.untrustedSources).toEqual(['note'])
  })

  it('the owner still confirms and undoes as before; skipping is always allowed', async () => {
    const a = app([callTool('refund', { amount: 100 }), say('Ready.'), callTool('refund', { amount: 7 }), say('Ready.')])
    const r = await chat(a.teovo, 'refund 100')
    expect((await a.post(`/cards/${r.cards[0]!.id}/confirm`)).status).toBe(200)
    expect((await a.post(`/cards/${r.cards[0]!.id}/undo`)).status).toBe(200)
    const r2 = await chat(a.teovo, 'refund 7', { threadId: r.threadId! })
    await a.teovo.setSwitches({ enabled: false })
    expect((await a.post(`/cards/${r2.cards[0]!.id}/skip`)).status).toBe(200)
    expect(a.applied).toEqual([{ amount: 100 }, 'undone'])
  })
})
