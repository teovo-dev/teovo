import { callTool, say, scriptedModel } from '@teovo/server/testing'
import type { UIMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant } from './assistant'
import { encodeDataUrl, memoryFiles } from './files'
import { cardSteps, fileParts, type RunCard, type RunFile } from './run-detail'
import { memoryStorage, type RunSummary, type StepRecord, type StoredCard } from './storage'
import { defineTool, type Identity } from './tools'

const owner: Identity = { tenantId: 'shop', userId: 'nisha', role: 'owner' }
const staff: Identity = { tenantId: 'shop', userId: 'ravi', role: 'staff' }
const png = encodeDataUrl('image/png', new Uint8Array([1, 2, 3]))

type Detail = { question?: string; files: RunFile[]; cards: RunCard[]; keepDays?: number; steps: StepRecord[] }

/** A shop where a screenshot of an order becomes an order card; the order card says what it saved. */
function shop(opts: { changed?: 'ok' | 'throws' | 'bad-link' } = {}) {
  const storage = memoryStorage()
  const files = memoryFiles()
  const who = { current: staff }
  const changedCtx: { role?: string }[] = []
  const teovo = createAssistant({
    identify: () => who.current, asUser: (i) => ({ as: i.userId }), instructions: 'Help.', storage, attachments: {},
    files: { store: files, keepDays: 30 },
    redact: { patterns: ['phone'] },
    tools: [
      defineTool({ name: 'find_customer', kind: 'read', description: 'Find', input: z.object({ name: z.string() }), run: () => ({ id: 7, name: 'Riya' }) }),
      defineTool({
        name: 'propose_order', kind: 'propose', description: 'Prepare an order.', input: z.object({ qty: z.number() }),
        run: ({ qty }) => ({ kind: 'order', title: `Order of ${qty}`, before: null, after: { qty, phone: '98765 43210' }, payload: { qty } }),
      }),
    ],
    models: [scriptedModel((_, i) => [callTool('find_customer', { name: 'Riya' }), callTool('propose_order', { qty: 2 }), callTool('propose_order', { qty: 5 }), say('Prepared two orders.')][i % 4]!)],
    cards: {
      order: {
        apply: (p: { qty: number }) => ({ undo: { orderId: 100 + p.qty } }),
        undo: () => {},
        ...(opts.changed ? {
          changed: (p: { qty: number }, applied: { undo: unknown; status: string }, ctx: { identity: Identity; db: unknown }) => {
            changedCtx.push({ role: ctx.identity.role })
            if (opts.changed === 'throws') throw new Error('db down')
            const id = (applied.undo as { orderId: number }).orderId
            return { text: `Order #${id} saved for ${p.qty} tubs (${applied.status}), call 98765 43210`, link: { label: 'Open order', to: opts.changed === 'bad-link' ? 'https://evil.test/x' : `/orders/${id}` } }
          },
        } : {}),
      },
    },
  })
  const call = async (path: string, as: Identity, init?: RequestInit) => { who.current = as; return teovo.fetch(new Request(`https://a.test/api/assistant${path}`, init)) }
  const send = async (parts: UIMessage['parts']) => {
    const res = await call('/chat', staff, { method: 'POST', body: JSON.stringify({ message: { id: crypto.randomUUID(), role: 'user', parts } }) })
    await res.text()
    return res.headers.get('x-teovo-thread')!
  }
  const detail = async (): Promise<Detail & { id: string }> => {
    const { runs } = (await (await call('/runs', owner)).json()) as { runs: RunSummary[] }
    const { run } = (await (await call(`/runs/${runs[0]!.id}`, owner)).json()) as { run: Detail & { id: string } }
    return run
  }
  return { teovo, storage, files, call, send, detail, changedCtx }
}

describe('run viewer: the whole reply', () => {
  it('lists the pictures on the question, serves them to admins only, and says when one is gone', async () => {
    const s = shop()
    const thread = await s.send([{ type: 'text', text: 'enter this order' }, { type: 'file', mediaType: 'image/png', filename: 'chat.png', url: png }])
    const run = await s.detail()
    expect(run.question).toBe('enter this order')
    expect(run.keepDays).toBe(30)
    const stored = [...s.files.files.values()][0]!
    expect(run.files).toEqual([{ id: stored.id, mediaType: 'image/png', filename: 'chat.png', available: true }])

    const pic = await s.call(`/runs/${run.id}/files/${stored.id}`, owner)
    expect(pic.status).toBe(200)
    expect(pic.headers.get('content-type')).toBe('image/png')
    expect(pic.headers.get('content-security-policy')).toContain('sandbox')
    expect(new Uint8Array(await pic.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
    // Staff can't, even though it is their own picture: this route is the admin's.
    expect((await s.call(`/runs/${run.id}/files/${stored.id}`, staff)).status).toBe(403)
    // A file of another conversation is not served through this run.
    const elsewhere = crypto.randomUUID()
    await s.files.put({ id: elsewhere, tenantId: 'shop', userId: 'ravi', threadId: crypto.randomUUID(), mediaType: 'image/png', bytes: new Uint8Array([9]) })
    expect((await s.call(`/runs/${run.id}/files/${elsewhere}`, owner)).status).toBe(410)
    expect(thread).toBeTruthy()

    // Removed after keepDays: the run says so, and the file route explains.
    s.files.files.delete(stored.id)
    expect((await s.detail()).files[0]).toMatchObject({ id: stored.id, available: false })
    const gone = await s.call(`/runs/${run.id}/files/${stored.id}`, owner)
    expect(gone.status).toBe(410)
    expect(((await gone.json()) as { error: string }).error).toContain('30 days')
  })

  it("shows each card's outcome, who decided it and when, next to the step that made it", async () => {
    const s = shop()
    const thread = await s.send([{ type: 'text', text: 'two orders please' }])
    const [first, second] = await s.storage.listCards(thread)
    expect((await s.call(`/cards/${first!.id}/confirm`, staff, { method: 'POST', body: '{}' })).status).toBe(200)
    expect((await s.call(`/cards/${second!.id}/skip`, staff, { method: 'POST', body: '{}' })).status).toBe(200)
    const run = await s.detail()
    const proposeSteps = run.steps.filter((x) => x.name === 'propose_order').map((x) => x.seq)
    expect(run.cards).toHaveLength(2)
    expect(run.cards[0]).toMatchObject({ id: first!.id, title: 'Order of 2', status: 'confirmed', decidedBy: 'ravi', step: proposeSteps[0], source: 'tool:propose_order' })
    expect(run.cards[0]!.decidedAt).toBeTruthy()
    expect(run.cards[1]).toMatchObject({ status: 'skipped', decidedBy: 'ravi', step: proposeSteps[1] })
    // The card's after is hidden like the run log; what undo needs never leaves the server.
    expect(JSON.stringify(run.cards)).not.toContain('98765')
    expect(JSON.stringify(run.cards)).not.toContain('orderId')
    expect(run.cards[0]!.change).toBeUndefined()

    expect((await s.call(`/cards/${first!.id}/undo`, staff, { method: 'POST', body: '{}' })).status).toBe(200)
    expect((await s.detail()).cards[0]).toMatchObject({ status: 'undone', decidedBy: 'ravi' })
    expect((await s.detail()).cards[0]!.undoneAt).toBeTruthy()
  })

  it('a card still waiting says so', async () => {
    const s = shop()
    await s.send([{ type: 'text', text: 'two orders please' }])
    expect((await s.detail()).cards.map((c) => c.status)).toEqual(['shown', 'shown'])
  })

  it("says what a confirmed card changed, in the app's words, run as the admin looking", async () => {
    const s = shop({ changed: 'ok' })
    const thread = await s.send([{ type: 'text', text: 'two orders please' }])
    const [first] = await s.storage.listCards(thread)
    await s.call(`/cards/${first!.id}/confirm`, staff, { method: 'POST', body: '{}' })
    const run = await s.detail()
    expect(run.cards[0]!.change).toEqual({ text: expect.stringContaining('Order #102 saved for 2 tubs (confirmed)'), link: { label: 'Open order', to: '/orders/102' } })
    expect(JSON.stringify(run.cards[0]!.change)).not.toContain('98765')
    // Only decided cards are asked about; the waiting one is not.
    expect(run.cards[1]!.change).toBeUndefined()
    expect(s.changedCtx).toEqual([{ role: 'owner' }])
  })

  it('drops a link outside the app, and says so plainly when the app could not answer', async () => {
    const bad = shop({ changed: 'bad-link' })
    const t1 = await bad.send([{ type: 'text', text: 'two orders please' }])
    await bad.call(`/cards/${(await bad.storage.listCards(t1))[0]!.id}/confirm`, staff, { method: 'POST', body: '{}' })
    expect((await bad.detail()).cards[0]!.change).toEqual({ text: expect.any(String) })

    const broken = shop({ changed: 'throws' })
    const t2 = await broken.send([{ type: 'text', text: 'two orders please' }])
    await broken.call(`/cards/${(await broken.storage.listCards(t2))[0]!.id}/confirm`, staff, { method: 'POST', body: '{}' })
    expect((await broken.detail()).cards[0]!.change).toEqual({ error: 'The app could not say what this changed.' })
  })
})

describe('run detail helpers', () => {
  it('reads file parts: stored ids, pictures kept in the message, and never another site', () => {
    const id = crypto.randomUUID()
    const m: UIMessage = { id: 'm', role: 'user', parts: [
      { type: 'text', text: 'hi' },
      { type: 'file', mediaType: 'image/png', url: `teovo-file:${id}` },
      { type: 'file', mediaType: 'image/jpeg', filename: 'a.jpg', url: 'data:image/jpeg;base64,AAAA' },
      { type: 'file', mediaType: 'image/svg+xml', url: 'data:image/svg+xml;base64,AAAA' },
      { type: 'file', mediaType: 'image/png', url: 'https://elsewhere.test/x.png' },
      { type: 'file', mediaType: 'image/png', url: 'teovo-file:not-an-id' },
    ] }
    expect(fileParts(m)).toEqual([
      { mediaType: 'image/png', id, stored: true },
      { mediaType: 'image/jpeg', filename: 'a.jpg', url: 'data:image/jpeg;base64,AAAA', stored: false },
      { mediaType: 'image/svg+xml', stored: false },
      { mediaType: 'image/png', stored: false },
    ])
  })

  it('pairs cards with the propose steps that made them, skipping failed steps', () => {
    const step = (seq: number, name: string, error?: string): StepRecord => ({ runId: 'r', seq, type: 'tool', name, truncated: false, durationMs: 1, ...(error ? { error } : {}) })
    const card = (id: string, source?: string) => ({ id, source }) as StoredCard
    const pairs = cardSteps([step(3, 'propose_b'), step(0, 'read'), step(1, 'propose_a', 'refused'), step(2, 'propose_a')], [card('a', 'tool:propose_a'), card('b', 'tool:propose_b'), card('f', 'form:x')])
    expect([...pairs]).toEqual([['a', 2], ['b', 3]])
  })
})
