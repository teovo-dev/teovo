// The public demo (DEMO_PUBLIC=1): what makes the example safe to put on the internet for strangers.
// - Every visitor gets a random id in a signed, HttpOnly cookie, and with it a tenant and a copy of the shop of their
//   own, so nobody sees or changes anyone else's orders or conversations.
// - Three caps on what it can cost: per visitor (Teovo's `limits`), per address and for everyone per day (Teovo's
//   `spend`, fed by `on.usage`).
// - The built page (vite build → dist/) served from the same origin as the API.
// Nothing here calls a model. server.ts wires it in; without the flag none of it runs.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import type { Identity, Limits, ReplyLimits, SpendRules } from '@teovo/server'
import { createShop, type Shop } from './shop.js'

export interface DemoOptions {
  /** Signs the visitor cookie (TEOVO_KEY_SECRET; a key of its own is derived from it). At least 32 characters. */
  secret: string
  /** The most shop copies held in memory; the one used longest ago goes first. Default 500. */
  maxVisitors?: number
  /** A visitor's shop is dropped after this long without a request. Default 2 hours. */
  idleMs?: number
  /** New visitors one address may start in a day. Default 10. */
  visitorsPerIp?: number
  /** Messages one visitor may send in a day, owner and staff together. Default 30. */
  visitorMessages?: number
  /** Replies and form reads one address may ask for in a day, across its visitors. Default 80. */
  ipReplies?: number
  /** Requests one address may send to the API in a minute (the page reads the shop once a second). Default 600. */
  ipRequestsPerMinute?: number
  /** The most everyone together may cost in model fees in a day, in dollars (by `prices`). Default 3. */
  dailyUsd?: number
  /** Dollars per million tokens, per model id. A model not listed is priced like the dearest one here. */
  prices?: Record<string, { input: number; output: number }>
  /** The clock, for tests. */
  now?: () => number
}

export const DEMO_PRICES: Record<string, { input: number; output: number }> = {
  'gemini-2.5-flash': { input: 0.3, output: 2.5 },
  'gemini-2.5-flash-lite': { input: 0.1, output: 0.4 },
  'gemini-embedding-001': { input: 0.15, output: 0 },
}

export const COOKIE = 'tv_demo'
// Each visitor is a guest: a tenant of their own (their shop), with an owner and a staff user inside it.
const TENANT = 'guest-'
const DAY_FULL = 'The demo has answered as much as it may for today. It starts again tomorrow (midnight UTC); to keep going now, run it yourself: github.com/teovo-dev/teovo.'
const IP_FULL = 'This network has used its share of the demo for today. It starts again tomorrow (midnight UTC).'

type UsageRow = { model: string; unit: string; amount: number }

export type PublicDemo = ReturnType<typeof publicDemo>

export function publicDemo(o: DemoOptions) {
  if (!o.secret || o.secret.length < 32) throw new Error('The public demo needs TEOVO_KEY_SECRET: 32 or more random characters.')
  const now = o.now ?? Date.now
  const { maxVisitors = 500, idleMs = 2 * 3_600_000, visitorsPerIp = 10, visitorMessages = 30, ipReplies = 80, ipRequestsPerMinute = 600, dailyUsd = 3, prices = DEMO_PRICES } = o
  const dearest = Object.values(prices).reduce((a, p) => (p.output > a.output ? p : a), { input: 0, output: 0 })

  // ---------- The cookie: <id>.<signature>. The signature stops anyone making ids up (each id costs memory). ----------
  const key = createHmac('sha256', o.secret).update('teovo-demo-visitor-cookie').digest()
  const sign = (id: string) => createHmac('sha256', key).update(id).digest('base64url')
  /** The visitor id in a Cookie header, or null when there is none or its signature is wrong. */
  function read(cookieHeader: string | null | undefined): string | null {
    for (const part of (cookieHeader ?? '').split(';')) {
      const [name, value] = part.trim().split('=') as [string, string?]
      if (name !== COOKIE || !value) continue
      const [id, sig] = value.split('.') as [string, string?]
      if (!/^[\w-]{22}$/.test(id) || !sig) return null
      const a = Buffer.from(sig), b = Buffer.from(sign(id))
      return a.length === b.length && timingSafeEqual(a, b) ? id : null
    }
    return null
  }

  // ---------- Today's counts (the UTC day, like Teovo's own limits); they start again at midnight and on a restart. ----
  let day = ''
  let spent = 0                              // dollars of model fees, from every usage row
  const started = new Map<string, number>()  // visitors started, per address
  const asked = new Map<string, number>()    // replies and reads, per address
  const holds = new Map<string, number>()    // dollars set aside for replies being written, by run
  function today() {
    const d = new Date(now()).toISOString().slice(0, 10)
    if (d !== day) { day = d; spent = 0; started.clear(); asked.clear() }
  }
  const held = () => { let n = 0; for (const h of holds.values()) n += h; return n }

  // ---------- Visitors: id → their shop. A Map keeps insertion order, so the first key is the one used longest ago. ----
  const visitors = new Map<string, { shop: Shop; ip: string; seen: number }>()
  function touch(id: string, ip?: string) {
    const v = visitors.get(id) ?? { shop: createShop(), ip: ip ?? '', seen: 0 }
    visitors.delete(id)
    visitors.set(id, v)
    v.seen = now()
    if (ip) v.ip = ip
    while (visitors.size > maxVisitors) visitors.delete(visitors.keys().next().value!)
    return v
  }
  /** Drop the shops nobody has used for `idleMs`. server.ts calls it every few minutes. */
  function sweep() {
    for (const [id, v] of visitors) { if (now() - v.seen >= idleMs) visitors.delete(id); else break }
    return visitors.size
  }

  /**
   * A page load: the visitor's cookie if it is a good one, else a new visitor and the Set-Cookie line for it, or
   * `refused` when this address has started too many today (the page then has no session and says so).
   */
  function visit(cookieHeader: string | null | undefined, ip: string, secure = true): { id: string; setCookie?: string } | { refused: string } {
    const known = read(cookieHeader)
    if (known) { touch(known, ip); return { id: known } }
    today()
    const n = started.get(ip) ?? 0
    if (n >= visitorsPerIp) return { refused: IP_FULL }
    started.set(ip, n + 1)
    const id = randomBytes(16).toString('base64url')
    touch(id, ip)
    // Lax, not Strict: the link from the website must arrive with the cookie, or every click would start a new visitor.
    // HttpOnly: the page's scripts never see it. A week, then a new shop.
    return { id, setCookie: `${COOKIE}=${id}.${sign(id)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${secure ? '; Secure' : ''}` }
  }

  /** An API request: the visitor id from its cookie (their address remembered for the per-address cap), or null. */
  function visitor(cookieHeader: string | null | undefined, ip: string): string | null {
    const id = read(cookieHeader)
    if (id) touch(id, ip)
    return id
  }

  const tenantOf = (id: string) => TENANT + id
  /** The shop of a visitor's tenant. One whose copy was dropped (idle, a restart, the cap) starts from a fresh one. */
  function shopOf(tenantId: string): Shop {
    if (!tenantId.startsWith(TENANT)) throw new Error('Not a guest of the demo.')
    return touch(tenantId.slice(TENANT.length)).shop
  }

  /** Teovo's `identify`: the cookie's visitor is the tenant; the page's switch picks owner or staff inside it. */
  function identify(req: Request): Identity | null {
    const id = read(req.headers.get('cookie'))
    if (!id) return null
    const who = req.headers.get('x-demo-user') === 'staff' ? 'staff' : 'owner'
    return { tenantId: tenantOf(id), userId: `guest-${who}`, role: who }
  }

  // ---------- The caps ---------------------------------------------------------------------------------------------
  /** Whether this address may ask for one more reply or read today: true, or the sentence to show. Counts it. */
  function ask(ip: string): true | string {
    today()
    if (spent + held() >= dailyUsd) return DAY_FULL
    const n = asked.get(ip) ?? 0
    if (n >= ipReplies) return IP_FULL
    asked.set(ip, n + 1)
    return true
  }

  /** A brake on hammering the API: false once an address has sent its requests for this minute. */
  let minute = 0
  const requests = new Map<string, number>()
  function hit(ip: string): boolean {
    const m = Math.floor(now() / 60_000)
    if (m !== minute) { minute = m; requests.clear() }
    const n = (requests.get(ip) ?? 0) + 1
    requests.set(ip, n)
    return n <= ipRequestsPerMinute
  }

  /** Teovo's `on.usage`: every model call's tokens (replies, titles, reads, help search), priced into today's total. */
  function usage(rows: readonly UsageRow[]) {
    today()
    for (const r of rows) {
      const p = prices[r.model] ?? dearest
      if (r.unit === 'input_tokens') spent += (r.amount * p.input) / 1e6
      if (r.unit === 'output_tokens') spent += (r.amount * p.output) / 1e6
    }
  }

  /**
   * Teovo's `spend`, in dollars: the per-address and the everyone-per-day caps. A reply sets a little aside before it
   * starts and more as its tokens add up; when the day's total (fees so far, plus what running replies hold) would
   * pass the cap, a new reply is refused with a sentence and a running one ends with what it has.
   */
  const spend: SpendRules<unknown> = {
    hold: 0.002,
    step: 0.002,
    cost: (u) => ((u.input_tokens ?? 0) * dearest.input + (u.output_tokens ?? 0) * dearest.output) / 1e6,
    reserve: ({ identity, runId, amount, first }) => {
      if (first && holds.has(runId)) return true
      today()
      if (first) {
        const ok = ask(visitors.get(identity.tenantId.slice(TENANT.length))?.ip || 'unknown')
        if (ok !== true) return ok
      } else if (spent + held() + amount > dailyUsd) return false
      holds.set(runId, (holds.get(runId) ?? 0) + amount)
      return true
    },
    // What the reply cost is already in `spent` (from on.usage); settling only lets go of what was set aside.
    settle: ({ runId }) => { holds.delete(runId) },
  }

  /** Teovo's `limits`: one visitor's messages per day (owner and staff share the tenant's), one reply at a time. */
  const limits: Limits = { user: { messages: visitorMessages }, tenant: { messages: visitorMessages }, maxRunning: 1 }
  /** Teovo's `replyLimits`: a short leash on any one reply. */
  const replyLimits: ReplyLimits = { steps: 6, seconds: 60, cost: 0.03, prices }

  return {
    read, visit, visitor, identify, tenantOf, shopOf, sweep, ask, hit, usage, spend, limits, replyLimits,
    /** For the server's log and the tests. */
    state: () => { today(); return { day, spent, held: held(), visitors: visitors.size } },
  }
}

// ---------- The address a request came from ---------------------------------------------------------------------------
/**
 * `trust` says which proxy header to believe, as Teovo's `trustProxy` does: 'cloudflare' reads cf-connecting-ip, true
 * the last address in x-forwarded-for (the one the host's own proxy added); false uses the connection itself, which
 * behind a proxy is the proxy (then everyone shares one per-address cap).
 */
export function addressOf(headers: Record<string, string | string[] | undefined>, socket: string | undefined, trust: boolean | 'cloudflare'): string {
  const one = (h: string) => { const v = headers[h]; return Array.isArray(v) ? v.join(',') : v }
  const from = trust === 'cloudflare' ? one('cf-connecting-ip') : trust ? one('x-forwarded-for')?.split(',').map((s) => s.trim()).filter(Boolean).at(-1) : undefined
  return from || socket || 'unknown'
}

/**
 * For the shop's own routes that change something, now that a cookie says who is asking: was this sent by the demo's
 * own page? The same rule as Teovo's check for its routes (`allowedOrigins` left at its default): the Origin's host
 * must be the host the request was addressed to; with no Origin, the browser must not say it is another site.
 */
export function fromOwnPage(headers: Record<string, string | string[] | undefined>, trust: boolean | 'cloudflare' = false): boolean {
  const one = (h: string) => { const v = headers[h]; return Array.isArray(v) ? v[0] : v }
  const origin = one('origin')
  if (!origin) return one('sec-fetch-site') !== 'cross-site'
  let host: string
  try { host = new URL(origin).host.toLowerCase() } catch { return false }
  const own = [one('host'), ...(trust === true ? [one('x-forwarded-host')?.split(',')[0]?.trim()] : [])]
  return own.some((h) => h && h.toLowerCase() === host)
}

// ---------- The built page ---------------------------------------------------------------------------------------------
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json', '.txt': 'text/plain; charset=utf-8',
}

export interface StaticFile { status: number; headers: Record<string, string>; body: Buffer; page: boolean }

/**
 * Serves the files `vite build` wrote to `dir`. A path with no file extension gets index.html (the page routes by
 * itself); a missing file is null (the server answers 404). Never reads outside `dir`.
 * `frameAncestors`: sites that may show the page in a frame; none by default, so no other site can lay its own
 * buttons over the demo's Confirm.
 */
export function staticFiles(dir: string, opts: { frameAncestors?: readonly string[] } = {}) {
  const frames = opts.frameAncestors?.length ? `'self' ${opts.frameAncestors.join(' ')}` : `'none'`
  const safe = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin' }
  return async (pathname: string): Promise<StaticFile | null> => {
    let path: string
    try { path = decodeURIComponent(pathname) } catch { return null }
    if (path.includes('\0')) return null
    const page = !extname(path)
    const file = normalize(join(dir, page ? 'index.html' : path))
    if (file !== join(dir, 'index.html') && !file.startsWith(normalize(dir) + sep)) return null
    const body = await readFile(file).catch(() => null)
    if (!body) return null
    return {
      status: 200, body, page,
      headers: {
        ...safe, 'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        // Vite names assets by their contents, so those can be kept for good; the page itself may carry a visitor's
        // cookie, so no cache (a CDN's included) may keep it.
        'cache-control': page ? 'private, no-store' : path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
        ...(page ? { 'content-security-policy': `frame-ancestors ${frames}`, ...(opts.frameAncestors?.length ? {} : { 'x-frame-options': 'DENY' }) } : {}),
      },
    }
  }
}
