import { createAssistant, defineTool, memoryFiles, memoryStorage, type FileStore, type Storage } from '@teovo/server'
import { callTool, chat, say, scriptedModel } from '@teovo/server/testing'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { CloudError, cloudFiles, cloudStorage } from './index'
import { decode, encode } from './wire'

const URL_ = 'https://data.teovo.test'
const secret = 'an-app-secret-of-at-least-32-chars!'

/** Two projects, each with a store of its own, behind one stand-in service. */
function service() {
  const a = { id: 'proj-a', storage: memoryStorage(), files: memoryFiles() }
  const b = { id: 'proj-b', storage: memoryStorage(), files: memoryFiles() }
  const seen: Request[] = []
  const endpoint = fakeService((key) => (key === 'key-a' ? a : key === 'key-b' ? b : null))
  const fetch = (req: Request) => { seen.push(req.clone()); return endpoint(req) }
  return { a, b, endpoint, fetch, seen }
}

/**
 * A stand-in for Teovo Cloud's data service, for these tests only: it takes a call off the wire and runs it on the
 * store the key opens. The real service, with its limits, checks and projects, is not part of this package.
 */
function fakeService(project: (key: string) => { storage: Storage; files?: FileStore } | null) {
  return async (req: Request): Promise<Response> => {
    const key = /^Bearer (.+)$/.exec(req.headers.get('authorization') ?? '')?.[1]
    const p = key ? project(key) : null
    if (!p) return Response.json({ error: { code: 'unauthorized', message: 'The project key is missing or not known.' } }, { status: 401 })
    const { m, a } = JSON.parse(await req.text()) as { m: string; a: unknown[] }
    const [group, name] = m.split('.') as [string, string]
    const target = (group === 'storage' ? p.storage : group === 'queue' ? p.storage.queue : p.files) as unknown as Record<string, (...args: unknown[]) => unknown>
    try { return Response.json({ r: encode(await target[name]!(...(decode(a) as unknown[]))) }) }
    catch { return Response.json({ error: { code: 'failed', message: 'The data service could not do that.' } }, { status: 500 }) }
  }
}

describe('the wire format', () => {
  it('keeps dates, bytes and left-out arguments, which JSON would lose', () => {
    const at = new Date('2026-11-30T10:00:00.000Z')
    const back = decode(JSON.parse(JSON.stringify(encode(['t', undefined, at, new Uint8Array([0, 255, 7]), { a: undefined, b: null }])))) as unknown[]
    expect(back[1]).toBeUndefined()
    expect(back).toHaveLength(5)
    expect(back[2]).toEqual(at)
    expect(back[3]).toEqual(new Uint8Array([0, 255, 7]))
    expect(back[4]).toEqual({ b: null })
  })

  it("never mistakes an app's own data for a tag, and keeps __proto__ as plain data", () => {
    const payload = { '~tv': 'd', v: 'not a date', nested: [{ '~tv': 'u' }] }
    expect(decode(JSON.parse(JSON.stringify(encode(payload))))).toEqual(payload)
    const hostile = decode(JSON.parse('{"__proto__":{"admin":true},"x":1}')) as Record<string, unknown>
    expect(({} as { admin?: boolean }).admin).toBeUndefined()
    expect(Object.getPrototypeOf(hostile)).toBe(Object.prototype)
    expect(() => decode({ '~tv': 'zzz' })).toThrow()
  })
})

describe('cloudStorage and cloudFiles', () => {
  it("keeps two projects apart: one's key never reaches the other's data", async () => {
    const { fetch, a, b } = service()
    const sa = cloudStorage({ key: 'key-a', url: URL_, secret, fetch })
    const sb = cloudStorage({ key: 'key-b', url: URL_, secret, fetch })
    const t = await sa.createThread('shop-1', 'u1')
    await sa.saveMessages(t.id, [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'only for project a' }] }])
    // The same tenant and user names in the other project, and the thread's real id.
    expect(await sb.getThread('shop-1', 'u1', t.id)).toBeNull()
    expect(await sb.listMessages(t.id)).toEqual([])
    expect(await sb.listThreads('shop-1', 'u1', 10)).toEqual([])
    await sb.setThreadTitle(t.id, 'taken over')
    await sb.wipe('shop-1')
    expect((await sa.getThread('shop-1', 'u1', t.id))?.title).toBeNull()
    expect(await sa.listMessages(t.id)).toHaveLength(1)
    expect([a.storage.threads.size, b.storage.threads.size]).toEqual([1, 0])
    await expect(cloudStorage({ key: 'key-c', url: URL_, secret, fetch }).listThreads('shop-1', 'u1', 10)).rejects.toMatchObject({ name: 'CloudError', code: 'unauthorized', status: 401 })
  })

  it('sends the key only in a header, to https, once, and follows no redirect', async () => {
    const { fetch, seen } = service()
    const s = cloudStorage({ key: 'key-a', url: `${URL_}/`, secret, fetch })
    await s.createThread('shop-1', 'u1')
    expect(seen).toHaveLength(1)
    expect(seen[0]!.url).toBe(`${URL_}/v1/data`)
    expect(seen[0]!.redirect).toBe('manual')
    // A redirect is an error, not somewhere to go: the key is never sent on to another address.
    let asked = 0
    const moved = cloudStorage({ key: 'key-a', url: URL_, secret, fetch: async () => { asked++; return new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/v1/data' } }) } })
    await expect(moved.createThread('shop-1', 'u1')).rejects.toMatchObject({ name: 'CloudError', status: 302 })
    expect(asked).toBe(1)
    expect(seen[0]!.headers.get('authorization')).toBe('Bearer key-a')
    expect(await seen[0]!.text()).not.toContain('key-a')

    for (const url of ['http://data.teovo.test', 'ftp://data.teovo.test', 'https://user:pw@data.teovo.test', 'https://data.teovo.test/?key=1', 'nowhere', ''])
      expect(() => cloudStorage({ key: 'key-a', url, secret }), url).toThrow(/teovo cloud: url/)
    expect(() => cloudStorage({ key: 'key-a', url: 'http://localhost:8787', secret })).not.toThrow()
    expect(() => cloudStorage({ key: '', url: URL_, secret })).toThrow(/key is missing/)

    // A call that fails is not sent again: a write sent twice could be counted twice.
    let tries = 0
    const failing = cloudStorage({ key: 'key-a', url: URL_, secret, fetch: async () => { tries++; return new Response('bad gateway', { status: 502 }) } })
    await expect(failing.addUsage([])).rejects.toBeInstanceOf(CloudError)
    expect(tries).toBe(1)
  })

  it('refuses to start in a browser', () => {
    const g = globalThis as { document?: unknown }
    g.document = {}
    try { expect(() => cloudStorage({ key: 'key-a', url: URL_, secret })).toThrow(/server key/) } finally { delete g.document }
  })

  it('wipes one person or the whole tenant, as asked', async () => {
    const { fetch, a } = service()
    const s = cloudStorage({ key: 'key-a', url: URL_, secret, fetch })
    await s.createThread('shop-1', 'u1'); await s.createThread('shop-1', 'u2'); await s.createThread('shop-2', 'u1')
    expect(await s.wipe('shop-1', 'u1')).toEqual({ threads: 1 })
    expect(a.storage.threads.size).toBe(2)
    expect(await s.wipe('shop-1')).toEqual({ threads: 1 })
    expect([...a.storage.threads.values()].map((t) => t.tenantId)).toEqual(['shop-2'])
  })

  it('keeps a whole chat with createAssistant: question, card, Confirm and Undo', async () => {
    const { fetch, a } = service()
    const applied: unknown[] = []
    const teovo = createAssistant({
      identify: () => ({ tenantId: 'shop-1', userId: 'u1', role: 'owner' }),
      asUser: () => null,
      models: [scriptedModel([callTool('record_payment', { amount: 200 }), say('Ready to confirm.')])],
      instructions: 'Help.',
      storage: cloudStorage({ key: 'key-a', url: URL_, secret, fetch }),
      tools: [defineTool({ name: 'record_payment', kind: 'propose', description: 'pay', input: z.object({ amount: z.number() }), run: ({ amount }) => ({ kind: 'record_payment', title: `Payment ₹${amount}`, payload: { amount } }) })],
      cards: { record_payment: { apply: (p) => { applied.push(p); return { undo: p } }, undo: (u) => { applied.push({ undone: u }) } } },
    })
    const reply = await chat(teovo, 'paid 200')
    expect(reply).toMatchObject({ status: 200, text: 'Ready to confirm.', tools: ['record_payment'], cards: [{ title: 'Payment ₹200', payload: { amount: 200 } }] })
    const card = reply.cards[0]!
    const decide = (what: string) => teovo.fetch(new Request(`https://teovo.test/cards/${card.id}/${what}`, { method: 'POST' }))
    expect((await decide('confirm')).status).toBe(200)
    expect((await decide('confirm')).status).not.toBe(200)   // a second tap applies nothing
    expect((await decide('undo')).status).toBe(200)
    expect(applied).toEqual([{ amount: 200 }, { undone: { amount: 200 } }])

    // All of it is in the project's store, and none of it anywhere else.
    expect([...a.storage.messages.get(reply.threadId!)!.map((m) => m.role)]).toEqual(['user', 'assistant'])
    expect([...a.storage.cards.values()].map((c) => [c.title, c.status])).toEqual([['Payment ₹200', 'undone']])
    expect([...a.storage.runs.values()].map((r) => r.status)).toEqual(['done'])
    expect(a.storage.usageRows.some((u) => u.unit === 'messages')).toBe(true)
  })

  it('runs the long-run queue over the wire', async () => {
    const { fetch } = service()
    const s = cloudStorage({ key: 'key-a', url: URL_, secret, fetch })
    const t = await s.createThread('shop-1', 'u1')
    const id = crypto.randomUUID()
    await s.startRun({ id, threadId: t.id, tenantId: 'shop-1', userId: 'u1', status: 'queued' })
    await s.queue.enqueue(id, { identity: { tenantId: 'shop-1', userId: 'u1', role: 'owner' }, messageId: 'm1', models: ['m'] })
    expect(await s.threadRun!(t.id, new Date(Date.now() - 60_000))).toBe(id)
    expect(await s.runningRuns('shop-1', 'u1', new Date(Date.now() + 60_000))).toBe(0)   // a Date arrives as a Date
    const [one, two] = await Promise.all([s.queue.claim(id, 'w1', 5000), s.queue.claim(id, 'w2', 5000)])
    expect([one, two].filter(Boolean)).toHaveLength(1)
    const worker = one ? 'w1' : 'w2'
    await s.queue.addEvents(id, 1, 0, [{ type: 'text-delta', delta: 'hi' }])
    expect(await s.queue.events(id, 1, -1)).toEqual([{ seq: 0, chunks: [{ type: 'text-delta', delta: 'hi' }] }])
    expect(await s.queue.requestStop('shop-1', id)).toBe(true)
    expect(await s.queue.renew(id, worker, 5000)).toEqual({ stop: true })
    expect(await s.queue.requestStop('shop-2', id)).toBe(false)
  })

  it('keeps files, bytes intact, per tenant', async () => {
    const { fetch } = service()
    const files = cloudFiles({ key: 'key-a', url: URL_, fetch })
    const bytes = new Uint8Array(70_000).map((_, i) => i % 256)
    await files.put({ id: 'f1', tenantId: 'shop-1', userId: 'u1', threadId: 't', mediaType: 'image/png', bytes })
    const back = await files.get('shop-1', 'f1')
    expect(back?.bytes).toEqual(bytes)
    expect(back?.mediaType).toBe('image/png')
    expect(await files.get('shop-2', 'f1')).toBeNull()
    expect(await cloudFiles({ key: 'key-b', url: URL_, fetch }).get('shop-1', 'f1')).toBeNull()
    expect(await files.removeFor!('shop-1')).toBe(1)
  })
})
