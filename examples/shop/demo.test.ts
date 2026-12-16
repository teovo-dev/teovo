// The public demo's promises (DEMO_PUBLIC=1): each visitor has a shop and conversations of their own, and the caps hold.
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAssistant, defineTool, memoryStorage } from '@teovo/server'
import { callTool, chat, say, scriptedModel, type Step } from '@teovo/server/testing'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { addressOf, COOKIE, fromOwnPage, publicDemo, staticFiles, type DemoOptions } from './demo'
import { createShop, type Shop } from './shop'

const SECRET = 'a-test-secret-that-is-long-enough-0123456789'
const make = (o: Partial<DemoOptions> = {}) => publicDemo({ secret: SECRET, ...o })
/** A new visitor from `ip`: the Cookie header their browser would send from then on. */
function arrive(demo: ReturnType<typeof make>, ip = '1.1.1.1') {
  const v = demo.visit(null, ip)
  if ('refused' in v) throw new Error(v.refused)
  return { id: v.id, cookie: v.setCookie!.split(';')[0]!, setCookie: v.setCookie! }
}

describe('the shop: one copy each', () => {
  it('a change in one shop is not in another', () => {
    const a = createShop(), b = createShop()
    const no = a.orders.find((o) => a.orderView(o).due > 0)!.no
    a.order(no).payments.push({ id: a.nextPayment(), amount: 50, date: '2026-01-01', method: 'Cash' })
    a.addExpense({ amount: 99, vendor: 'Only in A' })
    a.products[0]!.stock += 7
    a.customers[0]!.name = 'Renamed in A'
    expect(a.orderView(a.order(no)).paid).toBe(b.orderView(b.order(no)).paid + 50)
    expect(b.expenses.some((e) => e.vendor === 'Only in A')).toBe(false)
    expect(b.products[0]!.stock).toBe(a.products[0]!.stock - 7)
    expect(b.customers[0]!.name).not.toBe('Renamed in A')
  })
})

describe('the visitor cookie', () => {
  it('is HttpOnly, SameSite=Lax and Secure, and names the same visitor when it comes back', () => {
    const demo = make()
    const v = arrive(demo)
    expect(v.setCookie).toMatch(new RegExp(`^${COOKIE}=[\\w-]{22}\\.[\\w-]{43}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800; Secure$`))
    expect(demo.read(v.cookie)).toBe(v.id)
    expect(demo.visit(`other=1; ${v.cookie}`, '1.1.1.1')).toEqual({ id: v.id })
  })

  it('refuses an id nobody signed, a changed signature, and another server\'s cookie', () => {
    const demo = make()
    const v = arrive(demo)
    const [id, sig] = v.cookie.slice(COOKIE.length + 1).split('.') as [string, string]
    expect(demo.read(`${COOKIE}=${'A'.repeat(22)}.${sig}`)).toBeNull()
    expect(demo.read(`${COOKIE}=${id}.${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`)).toBeNull()
    expect(demo.read(`${COOKIE}=${id}`)).toBeNull()
    expect(demo.read(null)).toBeNull()
    expect(make({ secret: `${SECRET}-other` }).read(v.cookie)).toBeNull()
  })

  it('needs a real secret: no fallback', () => {
    expect(() => publicDemo({ secret: '' })).toThrow(/TEOVO_KEY_SECRET/)
    expect(() => publicDemo({ secret: 'short' })).toThrow(/TEOVO_KEY_SECRET/)
  })
})

describe('visitors: a tenant and a shop each, held for a while', () => {
  it('two visitors are two tenants with two shops; owner and staff share their visitor\'s', () => {
    const demo = make()
    const a = arrive(demo), b = arrive(demo, '2.2.2.2')
    const who = (cookie: string | null, user?: string) => demo.identify(new Request('https://demo.test/api', { headers: { ...(cookie ? { cookie } : {}), ...(user ? { 'x-demo-user': user } : {}) } }))
    const owner = who(a.cookie)!, staff = who(a.cookie, 'staff')!, other = who(b.cookie)!
    expect(owner).toEqual({ tenantId: `guest-${a.id}`, userId: 'guest-owner', role: 'owner' })
    expect(staff).toEqual({ tenantId: `guest-${a.id}`, userId: 'guest-staff', role: 'staff' })
    expect(other.tenantId).not.toBe(owner.tenantId)
    expect(who(null)).toBeNull()
    expect(who(`${COOKIE}=made-up.signature`)).toBeNull()
    expect(demo.shopOf(owner.tenantId)).toBe(demo.shopOf(staff.tenantId))
    expect(demo.shopOf(owner.tenantId)).not.toBe(demo.shopOf(other.tenantId))
    expect(() => demo.shopOf('guest-of-nobody-yet')).not.toThrow()   // a fresh shop, never someone else's
    expect(() => demo.shopOf('another-tenant')).toThrow()
  })

  it('drops a shop after its idle time, and the visitor then starts from a fresh one', () => {
    let t = 0
    const demo = make({ idleMs: 1000, now: () => t })
    const a = arrive(demo)
    const first = demo.shopOf(`guest-${a.id}`)
    first.addExpense({ amount: 1, vendor: 'Before' })
    t = 500
    const b = arrive(demo)
    t = 1200
    expect(demo.sweep()).toBe(1)                                      // a went (1200 idle), b stays (700)
    expect(demo.shopOf(`guest-${b.id}`).expenses.length).toBe(first.expenses.length - 1)
    const again = demo.shopOf(`guest-${a.id}`)
    expect(again).not.toBe(first)
    expect(again.expenses.some((e) => e.vendor === 'Before')).toBe(false)
  })

  it('holds at most maxVisitors shops: the one used longest ago goes first', () => {
    const demo = make({ maxVisitors: 2, visitorsPerIp: 10 })
    const a = arrive(demo), b = arrive(demo), shopA = demo.shopOf(`guest-${a.id}`), shopB = demo.shopOf(`guest-${b.id}`)
    demo.visitor(a.cookie, '1.1.1.1')                                 // a was used last, so b is the oldest
    arrive(demo)
    expect(demo.state().visitors).toBe(2)
    expect(demo.shopOf(`guest-${a.id}`)).toBe(shopA)
    expect(demo.shopOf(`guest-${b.id}`)).not.toBe(shopB)
  })

  it('one address starts only so many visitors a day', () => {
    let t = Date.UTC(2026, 0, 1, 12)
    const demo = make({ visitorsPerIp: 2, now: () => t })
    arrive(demo); const second = arrive(demo)
    expect(demo.visit(null, '1.1.1.1')).toEqual({ refused: expect.stringMatching(/network/) })
    expect('id' in demo.visit(null, '9.9.9.9')).toBe(true)            // another address is not held back
    expect(demo.visit(second.cookie, '1.1.1.1')).toEqual({ id: second.id })   // nor is someone who already has a cookie
    t += 24 * 3_600_000
    expect('id' in demo.visit(null, '1.1.1.1')).toBe(true)
  })
})

describe('the caps', () => {
  it('per address: so many replies a day, whichever visitor asks', () => {
    const demo = make({ ipReplies: 2 })
    expect(demo.ask('1.1.1.1')).toBe(true)
    expect(demo.ask('1.1.1.1')).toBe(true)
    expect(demo.ask('1.1.1.1')).toMatch(/network/)
    expect(demo.ask('2.2.2.2')).toBe(true)
  })

  it('for everyone: the day\'s model fees, priced per model, starting again the next day', () => {
    let t = Date.UTC(2026, 0, 1, 12)
    const demo = make({ dailyUsd: 1, now: () => t })
    demo.usage([{ model: 'gemini-2.5-flash', unit: 'input_tokens', amount: 1_000_000 }, { model: 'gemini-2.5-flash-lite', unit: 'output_tokens', amount: 1_000_000 }, { model: 'teovo', unit: 'messages', amount: 5 }])
    expect(demo.state().spent).toBeCloseTo(0.3 + 0.4)
    expect(demo.ask('1.1.1.1')).toBe(true)
    demo.usage([{ model: 'a-model-not-in-the-list', unit: 'output_tokens', amount: 200_000 }])   // priced as the dearest
    expect(demo.state().spent).toBeCloseTo(1.2)
    expect(demo.ask('1.1.1.1')).toMatch(/for today/)
    t += 24 * 3_600_000
    expect(demo.ask('1.1.1.1')).toBe(true)
  })

  it('money set aside for replies being written counts, and is let go when they end', async () => {
    const demo = make({ dailyUsd: 0.005 })
    const r = (runId: string, first = true, amount = 0.002) => demo.spend.reserve({ identity: { tenantId: 'guest-x', userId: 'guest-owner', role: 'owner' }, runId, threadId: 't', amount, first })
    expect(await r('a')).toBe(true)
    expect(await r('a')).toBe(true)                // the same reply asked again holds once
    expect(await r('b')).toBe(true)
    expect(await r('b', false)).toBe(false)        // 0.004 held + 0.002 more would pass the cap: the reply ends there
    expect(await r('c')).toBe(true)                // 0.004 held is still under it
    expect(await r('d')).toMatch(/for today/)      // 0.006 held is not
    for (const runId of ['a', 'b', 'c']) await demo.spend.settle({ identity: { tenantId: 'guest-x', userId: 'guest-owner', role: 'owner' }, runId, threadId: 't', status: 'done', used: {}, held: 0 })
    expect(demo.state().held).toBe(0)
    expect(await r('e')).toBe(true)
  })

  it('a brake on hammering: so many requests a minute per address', () => {
    let t = 0
    const demo = make({ ipRequestsPerMinute: 3, now: () => t })
    expect([1, 2, 3, 4].map(() => demo.hit('1.1.1.1'))).toEqual([true, true, true, false])
    expect(demo.hit('2.2.2.2')).toBe(true)
    t = 60_000
    expect(demo.hit('1.1.1.1')).toBe(true)
  })
})

// The same wiring as server.ts, on Teovo's test model and memory storage: identify, asUser, limits, spend and usage
// all come from the demo.
function app(demo: ReturnType<typeof make>, steps: Step[] | ((prompt: unknown, index: number) => Step)) {
  type Db = { shop: Shop }
  const sh = (ctx: { db: Db }) => ctx.db.shop
  const teovo = createAssistant({
    identify: demo.identify, asUser: (identity): Db => ({ shop: demo.shopOf(identity.tenantId) }),
    instructions: 'Help.', storage: memoryStorage(), models: [scriptedModel(steps)], followUps: false,
    limits: demo.limits, replyLimits: demo.replyLimits, spend: demo.spend, on: { usage: demo.usage },
    tools: [
      defineTool({ name: 'restock', kind: 'propose', description: 'Add stock.', input: z.object({ qty: z.number() }),
        run: ({ qty }, ctx) => { const p = sh(ctx).products[0]!; return { kind: 'restock', title: `Add ${qty}`, before: { stock: p.stock }, after: { stock: p.stock + qty }, payload: { qty } } } }),
    ],
    cards: { restock: { apply: ({ qty }: { qty: number }, ctx) => { sh(ctx).products[0]!.stock += qty; return { undo: qty } }, undo: (qty, _p, ctx) => { sh(ctx).products[0]!.stock -= qty as number } } },
  })
  const as = (v: { cookie: string }) => ({ headers: { cookie: v.cookie } })
  const post = (v: { cookie: string }, path: string) => teovo.fetch(new Request(`https://demo.test/api/assistant/${path}`, { method: 'POST', headers: { cookie: v.cookie, 'content-type': 'application/json' }, body: '{}' }))
  const get = (v: { cookie: string }, path: string) => teovo.fetch(new Request(`https://demo.test/api/assistant/${path}`, { headers: { cookie: v.cookie } }))
  return { teovo, as, post, get }
}

describe('the assistant in the public demo', () => {
  it('nobody without a cookie gets in', async () => {
    const { teovo } = app(make(), [say('Hi.')])
    expect((await chat(teovo, 'hi')).status).toBe(401)
    expect((await chat(teovo, 'hi', { headers: { cookie: `${COOKIE}=${'A'.repeat(22)}.${'B'.repeat(43)}` } })).status).toBe(401)
  })

  it('a confirmed card changes its visitor\'s shop and nobody else\'s; conversations and cards are theirs alone', async () => {
    const demo = make()
    const a = arrive(demo), b = arrive(demo, '2.2.2.2')
    const { teovo, as, post, get } = app(demo, [callTool('restock', { qty: 5 }), say('Ready.')])
    const before = demo.shopOf(`guest-${a.id}`).products[0]!.stock
    const r = await chat(teovo, 'we baked 5', as(a))
    expect(r.cards).toHaveLength(1)
    // The other visitor can't open the conversation or confirm the card.
    expect((await get(b, `threads/${r.threadId}`)).status).toBe(404)
    expect((await post(b, `cards/${r.cards[0]!.id}/confirm`)).status).toBe(404)
    expect(demo.shopOf(`guest-${a.id}`).products[0]!.stock).toBe(before)
    expect((await post(a, `cards/${r.cards[0]!.id}/confirm`)).status).toBe(200)
    expect(demo.shopOf(`guest-${a.id}`).products[0]!.stock).toBe(before + 5)
    expect(demo.shopOf(`guest-${b.id}`).products[0]!.stock).toBe(before)
    const list = async (v: { cookie: string }) => ((await (await get(v, 'threads')).json()) as { threads: unknown[] }).threads.length
    expect(await list(a)).toBe(1)
    expect(await list(b)).toBe(0)
  })

  it('a visitor has so many messages a day, owner and staff together', async () => {
    const demo = make({ visitorMessages: 2 })
    const a = arrive(demo), b = arrive(demo, '2.2.2.2')
    const { teovo, as } = app(demo, () => say('Hi.'))
    expect((await chat(teovo, 'one', as(a))).text).toBe('Hi.')
    expect((await chat(teovo, 'two', { headers: { cookie: a.cookie, 'x-demo-user': 'staff' } })).text).toBe('Hi.')
    const third = await chat(teovo, 'three', as(a))
    expect(third.status).toBe(429)
    expect(third.error).toMatch(/limit for today/)
    expect((await chat(teovo, 'one', as(b))).text).toBe('Hi.')        // the next visitor has their own
  })

  it('an address has so many replies a day, however many visitors it starts', async () => {
    const demo = make({ ipReplies: 2 })
    const a = arrive(demo, '7.7.7.7'), b = arrive(demo, '7.7.7.7'), c = arrive(demo, '8.8.8.8')
    const { teovo, as } = app(demo, () => say('Hi.'))
    expect((await chat(teovo, 'one', as(a))).text).toBe('Hi.')
    expect((await chat(teovo, 'two', as(b))).text).toBe('Hi.')
    const third = await chat(teovo, 'three', as(a))
    expect(third.text).toBe('')
    expect(`${third.status} ${third.error}`).toMatch(/network has used its share/)
    expect((await chat(teovo, 'one', as(c))).text).toBe('Hi.')
  })

  it('once the day\'s fees reach the cap, nobody gets a reply until tomorrow', async () => {
    let t = Date.UTC(2026, 0, 1, 12)
    const demo = make({ dailyUsd: 0.01, now: () => t })
    const a = arrive(demo)
    const { teovo, as } = app(demo, () => say('Hi.'))
    expect((await chat(teovo, 'one', as(a))).text).toBe('Hi.')
    demo.usage([{ model: 'gemini-2.5-flash', unit: 'output_tokens', amount: 10_000 }])   // $0.025
    const refused = await chat(teovo, 'two', as(a))
    expect(refused.text).toBe('')
    expect(`${refused.status} ${refused.error}`).toMatch(/as much as it may for today/)
    t += 24 * 3_600_000
    expect((await chat(teovo, 'three', as(a))).text).toBe('Hi.')
  })

  it('passes Teovo\'s own audit with no risks', () => {
    const { teovo } = app(make(), [say('Hi.')])
    expect(teovo.audit().filter((f) => f.level === 'risk')).toEqual([])
  })
})

describe('the built page', () => {
  const dir = mkdtempSync(join(tmpdir(), 'teovo-shop-dist-'))
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'index.html'), '<!doctype html><div id="root"></div>')
  writeFileSync(join(dir, 'assets', 'index-abc.js'), 'console.log(1)')
  writeFileSync(join(dir, '..', 'outside.txt'), 'secret')

  it('serves files, and the page for any path that is not a file', async () => {
    const files = staticFiles(dir)
    const js = (await files('/assets/index-abc.js'))!
    expect(js.headers['content-type']).toMatch(/javascript/)
    expect(js.headers['cache-control']).toMatch(/immutable/)
    expect(js.page).toBe(false)
    for (const path of ['/', '/orders/142', '/index']) {
      const page = (await files(path))!
      expect(page.body.toString()).toContain('id="root"')
      expect(page.page).toBe(true)
      expect(page.headers['cache-control']).toBe('private, no-store')   // it may carry a visitor's cookie
    }
    expect(await files('/assets/missing.js')).toBeNull()
  })

  it('never reads outside its folder', async () => {
    const files = staticFiles(dir)
    for (const path of ['/../outside.txt', '/..%2Foutside.txt', '/assets/../../outside.txt', '/%2e%2e/outside.txt', '/a%00.txt', '/%E0%A4%A.txt']) expect(await files(path)).toBeNull()
  })

  it('can\'t be framed by another site unless the app lists it', async () => {
    const closed = (await staticFiles(dir)('/'))!.headers
    expect(closed['content-security-policy']).toBe("frame-ancestors 'none'")
    expect(closed['x-frame-options']).toBe('DENY')
    const open = (await staticFiles(dir, { frameAncestors: ['https://teovo.dev'] })('/'))!.headers
    expect(open['content-security-policy']).toBe("frame-ancestors 'self' https://teovo.dev")
    expect(open['x-frame-options']).toBeUndefined()
  })
})

describe('requests', () => {
  it('reads the address only from a header the host\'s proxy is trusted for', () => {
    const h = { 'x-forwarded-for': '6.6.6.6, 5.5.5.5', 'cf-connecting-ip': '4.4.4.4' }
    expect(addressOf(h, '10.0.0.1', false)).toBe('10.0.0.1')          // a client can send any header itself
    expect(addressOf(h, '10.0.0.1', true)).toBe('5.5.5.5')            // the one the proxy added, not the client's
    expect(addressOf(h, '10.0.0.1', 'cloudflare')).toBe('4.4.4.4')
    expect(addressOf({}, undefined, true)).toBe('unknown')
  })

  it('the shop\'s own changes are taken only from the demo\'s own page', () => {
    expect(fromOwnPage({ host: 'demo.teovo.dev', origin: 'https://demo.teovo.dev' })).toBe(true)
    expect(fromOwnPage({ host: 'demo.teovo.dev', origin: 'https://evil.test' })).toBe(false)
    expect(fromOwnPage({ host: 'demo.teovo.dev', origin: 'null' })).toBe(false)
    expect(fromOwnPage({ host: 'demo.teovo.dev', 'sec-fetch-site': 'cross-site' })).toBe(false)
    expect(fromOwnPage({ host: 'demo.teovo.dev' })).toBe(true)        // no browser: a script carries no one's cookie
    expect(fromOwnPage({ host: 'internal:8080', 'x-forwarded-host': 'demo.teovo.dev', origin: 'https://demo.teovo.dev' })).toBe(false)
    expect(fromOwnPage({ host: 'internal:8080', 'x-forwarded-host': 'demo.teovo.dev', origin: 'https://demo.teovo.dev' }, true)).toBe(true)
  })
})
