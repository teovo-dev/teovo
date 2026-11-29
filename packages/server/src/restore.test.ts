import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant } from './assistant'
import type { CardHandler } from './cards'
import { memoryStorage } from './storage'
import { callTool, chat, say, scriptedModel } from './testing'
import { defineTool, type Identity } from './tools'

const nisha: Identity = { tenantId: 'shop', userId: 'nisha', role: 'owner' }

/** A document with a version history, like an editor keeps. */
function docs() {
  const doc = { title: 'Menu', body: 'Bread ₹50' }
  const versions: { title: string; body: string }[] = []
  return { doc, versions }
}

function app(handler: (d: ReturnType<typeof docs>) => CardHandler) {
  const d = docs()
  const storage = memoryStorage()
  const tools = [defineTool({
    name: 'rewrite', kind: 'propose', description: 'Rewrite the menu', input: z.object({ body: z.string() }),
    run: ({ body }) => ({ kind: 'rewrite', title: 'Rewrite the menu', before: { body: d.doc.body }, after: { body }, payload: { body } }),
  })]
  const teovo = createAssistant({
    identify: () => nisha, asUser: () => null, instructions: 'Help.', storage, tools,
    models: [scriptedModel([callTool('rewrite', { body: 'Bread ₹60, Buns ₹20' }), say('Ready to confirm.')])],
    cards: { rewrite: handler(d) },
  })
  const decide = async (decision: string) => {
    const out = await chat(teovo, 'raise bread to 60 and add buns')
    const id = (await storage.listCards(out.threadId!))[0]!.id
    const first = await teovo.fetch(new Request(`https://a.test/cards/${id}/${decision}`, { method: 'POST' }))
    return { id, first, again: (what: string) => teovo.fetch(new Request(`https://a.test/cards/${id}/${what}`, { method: 'POST' })) }
  }
  return { d, storage, decide }
}

const versioned = (d: ReturnType<typeof docs>): CardHandler => ({
  current: () => ({ body: d.doc.body }),
  snapshot: () => { d.versions.push({ ...d.doc }); return d.versions.length - 1 },   // a version id
  apply: ({ body }: { body: string }) => { d.doc.body = body },
  restore: (v) => { Object.assign(d.doc, d.versions[v as number]) },
})

describe('undo by restoring a version saved before the change', () => {
  it('saves a version just before applying, and Undo puts it back; the browser never sees the version', async () => {
    const a = app(versioned)
    const { first, again } = await a.decide('confirm')
    const body = await first.text()
    expect(JSON.parse(body).card).toMatchObject({ status: 'confirmed', reversible: true })
    expect(body).not.toContain('__teovo')
    expect(a.d.doc.body).toBe('Bread ₹60, Buns ₹20')
    expect(a.d.versions).toEqual([{ title: 'Menu', body: 'Bread ₹50' }])
    expect((await again('undo')).status).toBe(200)
    expect(a.d.doc.body).toBe('Bread ₹50')
  })

  it('won\'t restore over a change made after Confirm', async () => {
    const a = app(versioned)
    const { again } = await a.decide('confirm')
    a.d.doc.body = 'Edited by hand'
    const res = await again('undo')
    expect(res.status).toBe(409)
    expect(a.d.doc.body).toBe('Edited by hand')
  })

  it('a version that can\'t be saved refuses the change, and the card waits', async () => {
    const a = app((d) => ({ ...versioned(d), snapshot: () => { throw new Error('The history is full; clear old versions first.') } }))
    const { first, again } = await a.decide('confirm')
    expect([first.status, ((await first.json()) as { error: string }).error]).toEqual([422, 'The history is full; clear old versions first.'])
    expect(a.d.doc.body).toBe('Bread ₹50')
    expect((await again('skip')).status).toBe(200)   // still undecided, so it can be skipped
  })

  it('apply\'s own undo wins over the saved version', async () => {
    let undone: unknown
    const a = app((d) => ({ ...versioned(d), apply: ({ body }: { body: string }) => { const was = d.doc.body; d.doc.body = body; return { undo: { was } } }, undo: (u) => { undone = u; d.doc.body = (u as { was: string }).was } }))
    const { again } = await a.decide('confirm')
    expect((await again('undo')).status).toBe(200)
    expect(undone).toEqual({ was: 'Bread ₹50' })
  })
})
