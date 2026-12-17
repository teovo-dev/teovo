// Replies that need no model call: the app's own answer (`answer`), and an answer kept from the last time the same
// first question was asked (`cache`). Both become an ordinary reply: saved, in the run log, sent to `on.reply`.
import type { UIMessage } from 'ai'
import { appAction } from './paths.js'
import type { Page } from './screens.js'
import type { Action, Identity } from './tools.js'
import type { TeovoView } from './views.js'

/**
 * Why the app is asked for its own answer: 'first' before a model is called (return nothing to let the model
 * answer); 'limit' when the person's or tenant's limit is reached (nothing: the usual limit sentence); 'unavailable'
 * when no model can answer (every model is switched off, none is set up, or all failed before writing anything).
 */
export type AnswerWhen = 'first' | 'limit' | 'unavailable'

/** The app's own reply to a message, given without a model. */
export interface AppAnswer {
  /** The reply's words (Markdown, as a model's reply). */
  text: string
  /** Views shown under the words (a table, a record, tiles…): each checked against the view's shape. Not forms or tick lists. */
  views?: { view: string; data: unknown }[]
  /** Buttons under the reply; 'navigate' only to a path inside the app. */
  actions?: Action[]
  /** Up to 3 questions to offer next, as chips. */
  followUps?: string[]
  /**
   * Set when the words include text written outside the app (a customer's note, a web page), naming where it came
   * from ('customer note'). The conversation then counts as having read outside text: later cards are labelled and
   * wait for Confirm, and the model is told the reply quoted it.
   */
  untrusted?: string
}

export type AnswerFn<DB = unknown> = (ctx: {
  identity: Identity; page?: Page; db: DB
  /** The person's message. */
  text: string
  /** Messages already in the conversation (0 for its first). */
  history: number
  when: AnswerWhen
}) => AppAnswer | string | null | undefined | Promise<AppAnswer | string | null | undefined>

/** What Teovo tells a store about an answer it keeps (`AnswerStore.set`'s fourth argument). */
export interface KeptAbout {
  /** The question as asked (with `redact` applied). Keys are hashes; this is the only place a store sees it. */
  question: string
  /** The app's tags for it (`cache.keep`), so the store can retire answers by tag. Empty when it gave none. */
  tags: string[]
  /** Everything the key holds except the question (hashed): answers in one scope may be given for each other's questions (`cache.similar`). */
  scope: string
}

/** A kept question near the one asked (`AnswerStore.near`). */
export interface NearAnswer {
  /** The key its answer is kept under. */
  key: string
  /** The question it answered, as given to `keepVector`. */
  question: string
  /** Cosine similarity to the question asked, from -1 to 1. */
  score: number
}

/** Where cached answers are kept. Values are JSON text. A store shared by every server (KV, Redis) fits as it is. */
export interface AnswerStore {
  get(key: string): Promise<string | null | undefined> | string | null | undefined
  /**
   * Keep `value` under `key` for `seconds`. `about` has the question, the app's tags and the scope, for a store that
   * wants to retire answers by tag or list them; a store may ignore it.
   */
  set(key: string, value: string, seconds: number, about?: KeptAbout): Promise<unknown> | unknown
  /**
   * Optional, for `cache.similar`: keep a question's vector beside its answer, within `scope`, for as long as the
   * answer. Without it (and `near`) answers are found by the same question only.
   */
  keepVector?(v: { scope: string; key: string; question: string; vector: number[]; seconds: number; tags: string[] }): Promise<unknown> | unknown
  /** Optional, for `cache.similar`: the kept questions in `scope` closest to `vector`, best first, at most `limit`, none expired. */
  near?(q: { scope: string; vector: number[]; limit: number }): Promise<NearAnswer[]> | NearAnswer[]
  /** Optional: forget every answer kept with this tag (`cache.keep`'s `tags`). Teovo never calls it; the app does. */
  retire?(tag: string): Promise<unknown> | unknown
}

/** A tool call whose `ctx.show` is kept with an answer (`cache.shown`) and handed to the browser again on a hit. */
export interface KeptShown {
  /** The tool's name. */
  name: string
  /** What the model asked the tool for, as in the run log (redacted, clipped). */
  input?: unknown
  /** What the tool returned, as in the run log (redacted, clipped). */
  output?: unknown
  /** What it sent with `ctx.show`. */
  data: unknown
}

/** A finished reply that may be kept (`cache.keep`). Only replies that pass every rule of `cache` get here. */
export interface KeepReply {
  identity: Identity
  page?: Page
  /** The person's message (with `redact` applied). */
  question: string
  /** The reply's words. */
  answer: string
  /** The app's tools it called, in order, with their input as in the run log. */
  tools: { name: string; input: unknown }[]
  /** The views it showed (tables, charts, the app's own). */
  views: { view: string; data: unknown }[]
  /** What its tools sent with `ctx.show` (only with `cache.shown`; otherwise such a reply is never kept). */
  shown: KeptShown[]
}

/** What `cache.keep` decides for one reply: how long to keep it, and tags to retire it by. */
export interface KeepAnswer {
  /** How long to keep it, in seconds. Default `cache.seconds`. */
  seconds?: number
  /** Labels passed to the store (`AnswerStore.set`'s `about.tags`): a data version, the places it is about. */
  tags?: string[]
}

/** Match a question to one kept for another that means the same (`cache.similar`). */
export interface SimilarRules {
  /** The question as numbers (an embedding model). Called once per first question, and when an answer is kept. */
  embed: (text: string) => Promise<number[]> | number[]
  /**
   * Cosine similarity at or above which a kept question may stand for the one asked. Default 0.9. Embeddings put
   * different questions asked the same way close together ("volcanoes" and "earthquakes", "India in 2000" and "in
   * 2020"), so go lower only with `accept`.
   */
  min?: number
  /**
   * The app's own last word on a match: the question asked, the kept one (both with `redact` applied) and their
   * score. Return false when they differ in what matters (places, years, numbers, topic words). Default: every
   * match at or above `min` is taken.
   */
  accept?: (asked: string, kept: string, score: number) => boolean | Promise<boolean>
  /** How many near questions to look at, best first. Default 5. */
  limit?: number
}

export interface CacheRules<DB = unknown> {
  /** How long an answer is kept, in seconds. Default 86,400 (a day). */
  seconds?: number
  /**
   * Who may get an answer that was written for someone else. 'person' (default): only the same person asking again.
   * 'tenant': everyone in the tenant with the same role. 'everyone': every tenant, the same role. The answer was
   * made with the first asker's access to data, so share only when everyone it reaches may see the same data
   * (public facts, a help guide); `teovo audit` lists it as a check.
   */
  share?: 'person' | 'tenant' | 'everyone'
  /**
   * More that the answer depends on, added to the key: the person's language, their plan, a data version. Return
   * null to leave this message out of the cache. Default: nothing more.
   */
  key?: (ctx: { identity: Identity; page?: Page; db: DB; text: string }) => string | null | undefined | Promise<string | null | undefined>
  /** Where answers are kept. Default: this server's memory (lost on a restart, not shared between servers). */
  store?: AnswerStore
  /** With the default store: how many answers it keeps before dropping the oldest. Default 2,000. */
  max?: number
  /**
   * Keep replies whose tools put something on the app's screen (`ctx.show`): what each call showed is kept with the
   * answer and sent to the browser again on a hit, so `onToolResult` / `useToolResult` get it as in a live reply
   * (with that call's input and output as in the run log). The data was read with the first asker's access, as the
   * answer's views were; with `share` it reaches the others too. Default false: such a reply is never kept.
   */
  shown?: boolean
  /**
   * Decide, for each reply that may be kept, whether to keep it and for how long: `false` or `null` keeps nothing
   * (an answer about today), `{ seconds }` overrides `seconds`, `{ tags }` go to the store (`AnswerStore.set`) so
   * it can retire answers by tag. Nothing (or `{}`) keeps it for `seconds`. It can't keep what the rules above
   * refuse. A throw goes to on.error and keeps nothing. Default: every such reply, for `seconds`.
   */
  keep?: (reply: KeepReply) => KeepAnswer | false | null | undefined | void | Promise<KeepAnswer | false | null | undefined | void>
  /**
   * Give an answer to people of every role, not only the asker's: the role is left out of the key. Only for apps
   * whose roles all have the same tools and see the same data for these questions; a role that differs could be
   * given what another role's tools found. A kept answer whose tools this person's role doesn't have (or the tenant
   * switched off) is still never given to them. `teovo audit` lists it as the check `answers-across-roles`.
   * Default false.
   */
  anyRole?: boolean
  /**
   * Also give the answer kept for a question that means the same, in other words. Needs a store with `keepVector`
   * and `near` (the default store has them). Looked for only within the same scope: everything in the key but the
   * question (who may share it, role, screen, settings, prompt version, mode and `key`). The store then holds the
   * questions themselves, beside their vectors. `teovo audit` lists it as the check `answers-by-meaning` when it
   * has no `accept`. Default: off, the same question only.
   */
  similar?: SimilarRules
}

type ReadyPart = { type: 'text'; text: string } | { type: 'data-view' | 'data-action' | 'data-sources'; data: unknown }

/** A reply that is ready before any model is called. Plain data: it rides in a queued run's job. */
export interface Ready {
  source: 'app' | 'cache'
  parts: ReadyPart[]
  followUps?: string[]
  /** The source of outside text the words include (AppAnswer.untrusted). */
  outside?: string
  /** A kept answer's `ctx.show` data, sent to the browser again (`cache.shown`). */
  shown?: KeptShown[]
  /** The tools a kept answer used: with `cache.anyRole`, it is given only to roles that have them all. */
  tools?: string[]
}

const MAX_TEXT = 20_000
const clean = (s: string, max: number) => s.replace(/\s+/g, ' ').trim().slice(0, max)

/** The app's answer, checked: its views against their shapes, its buttons against the app's own paths. Throws on a bad one. */
export function checkAnswer(raw: AppAnswer | string, views: readonly TeovoView[]): Ready | null {
  const a: AppAnswer = typeof raw === 'string' ? { text: raw } : raw
  if (!a || typeof a.text !== 'string') throw new Error('answer must return its words as text (or nothing)')
  const parts: ReadyPart[] = []
  if (a.text.trim()) parts.push({ type: 'text', text: a.text.slice(0, MAX_TEXT) })
  for (const v of a.views ?? []) {
    const view = views.find((x) => x.name === v.view)
    if (!view) throw new Error(`answer showed the view "${v.view}", which is not in views`)
    // A form or a tick list ends in a card, with rules that depend on who asked: those stay with the model's tools.
    if (v.view === 'form' || (v.data as { pick?: unknown } | null)?.pick) throw new Error('answer cannot show a form or a tick list')
    parts.push({ type: 'data-view', data: { view: view.name, data: view.data.parse(v.data) } })
  }
  for (const b of a.actions ?? []) {
    const button = typeof b?.label === 'string' && typeof b.action === 'string' ? appAction(b) : null
    if (!button) throw new Error('answer gave a button that opens a page outside the app, or has no label')
    parts.push({ type: 'data-action', data: { label: clean(button.label, 80), action: button.action, ...(button.args ? { args: button.args } : {}) } })
  }
  if (!parts.length) return null
  const followUps = [...new Set((a.followUps ?? []).filter((f) => typeof f === 'string').map((f) => clean(f, 80)).filter(Boolean))].slice(0, 3)
  const outside = typeof a.untrusted === 'string' ? a.untrusted.replace(/[^\w .-]/g, '').slice(0, 40) || 'outside text' : undefined
  return { source: 'app', parts, ...(followUps.length ? { followUps } : {}), ...(outside ? { outside } : {}) }
}

/** Cosine similarity of two vectors (0 when either is empty or their lengths differ). */
export function cosine(a: readonly number[], b: readonly number[]): number {
  if (!a.length || a.length !== b.length) return 0
  let dot = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) { dot += a[i]! * b[i]!; na += a[i]! * a[i]!; nb += b[i]! * b[i]! }
  return na && nb ? dot / Math.sqrt(na * nb) : 0
}

/** The default store: this process's memory, oldest out first. Keeps vectors for `cache.similar` and retires by tag. */
export function memoryAnswers(max = 2000): AnswerStore & Required<Pick<AnswerStore, 'keepVector' | 'near' | 'retire'>> {
  const kept = new Map<string, { value: string; until: number; tags: string[]; scope?: string; question?: string; vector?: number[] }>()
  const live = (key: string) => {
    const hit = kept.get(key)
    if (hit && hit.until <= Date.now()) { kept.delete(key); return undefined }
    return hit
  }
  return {
    get(key) {
      return live(key)?.value ?? null
    },
    set(key, value, seconds, about) {
      kept.delete(key)
      kept.set(key, { value, until: Date.now() + seconds * 1000, tags: about?.tags ?? [], ...(about ? { scope: about.scope, question: about.question } : {}) })
      while (kept.size > Math.max(1, max)) kept.delete(kept.keys().next().value!)
    },
    keepVector({ scope, key, question, vector }) {
      const hit = live(key)
      if (hit) Object.assign(hit, { scope, question, vector: [...vector] })
    },
    near({ scope, vector, limit }) {
      const out: NearAnswer[] = []
      for (const key of [...kept.keys()]) {
        const hit = live(key)
        if (hit?.vector && hit.scope === scope) out.push({ key, question: hit.question ?? '', score: cosine(vector, hit.vector) })
      }
      return out.sort((a, b) => b.score - a.score).slice(0, Math.max(1, limit))
    },
    retire(tag) {
      for (const [key, hit] of kept) if (hit.tags.includes(tag)) kept.delete(key)
    },
  }
}

/** The same question however it was typed: case, spacing and the mark at its end don't matter. */
export const sameQuestion = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim().replace(/[\s?!.。？！]+$/u, '')

type KeyParts = { share: 'person' | 'tenant' | 'everyone'; identity: Identity; text: string; page?: Page; extra?: string; settings: unknown; version?: string; /** Leave the role out (`cache.anyRole`). */ anyRole?: boolean }

const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('')

/**
 * The key an answer is kept under: everything the answer may depend on. Who may share it (by `share`) and their
 * role (tools differ by role, unless `anyRole`), the question, the screen they asked from, the tenant's settings,
 * the prompt version and whatever the app adds. Hashed, so a store never holds the question or an id in its keys.
 * `scope` is the same without the question: answers that may stand for each other's questions (`cache.similar`).
 */
export async function cacheKeys(k: KeyParts): Promise<{ key: string; scope: string }> {
  const who = k.share === 'everyone' ? [] : k.share === 'tenant' ? [k.identity.tenantId] : [k.identity.tenantId, k.identity.userId]
  const page = k.page ? [k.page.path ?? '', k.page.record ?? null, k.page.state ?? null] : null
  // The role's place holds a marker when it is left out, so such a key never equals one made with a role.
  const role = k.anyRole ? { anyRole: true } : k.identity.role
  const all = (q: string | null) => JSON.stringify([k.share, who, role, q, page, k.extra ?? '', k.settings ?? null, k.version ?? ''])
  const [key, scope] = await Promise.all([sha(all(sameQuestion(k.text))), sha(all(null))])
  return { key: `teovo:answer:${key}`, scope: `teovo:scope:${scope}` }
}

/** The key an answer is kept under (see cacheKeys). */
export async function cacheKey(k: KeyParts): Promise<string> {
  return (await cacheKeys(k)).key
}

const CACHED_TYPES = new Set(['text', 'data-view', 'data-action', 'data-sources'])

/**
 * What of a finished reply may be kept for the next person who asks the same: its words, views, record links and
 * buttons. Null when it must not be kept: it made a card or a report (those belong to one person and one moment),
 * showed a form or a tick list, or said nothing worth keeping (one of `never`, Teovo's own sentences for a failure).
 */
export function cacheable(reply: UIMessage, never: readonly string[]): ReadyPart[] | null {
  const parts: ReadyPart[] = []
  for (const p of reply.parts) {
    const type = p.type as string
    if (type === 'data-card' || type === 'data-report' || type === 'data-outside' || type === 'file') return null
    if (!CACHED_TYPES.has(type)) continue   // steps and tool calls describe work that isn't done again
    if (type === 'text') {
      const text = (p as { text: string }).text
      if (never.some((n) => text.includes(n))) return null
      if (text.trim()) parts.push({ type: 'text', text })
      continue
    }
    const data = (p as { data: unknown }).data
    if (type === 'data-view') {
      const v = data as { view?: string; data?: { pick?: unknown }; submitted?: unknown }
      if (v.view === 'form' || v.view === 'choices' || v.data?.pick || v.submitted) return null
    }
    parts.push({ type: type as 'data-view', data })
  }
  return parts.some((p) => p.type === 'text' || p.type === 'data-view') ? parts : null
}

/**
 * A kept answer read back. Anything that isn't one (another version, a damaged value) is no hit; so is one with
 * `ctx.show` data when the app doesn't replay it (`shown`), since its words alone would leave the screen as it was.
 */
export function readCached(value: string | null | undefined, opts: { shown?: boolean } = {}): Ready | null {
  if (!value) return null
  try {
    const v = JSON.parse(value) as { v?: number; parts?: ReadyPart[]; followUps?: string[]; shown?: unknown; tools?: unknown }
    if (v.v !== 1 || !Array.isArray(v.parts) || !v.parts.length) return null
    if (!v.parts.every((p) => p && CACHED_TYPES.has(p.type) && (p.type === 'text' ? typeof p.text === 'string' : 'data' in p))) return null
    // A button kept by an older version, or put in the store by something else, still opens only the app's own pages.
    if (v.parts.some((p) => p.type === 'data-action' && !appAction(p.data as Action))) return null
    const followUps = Array.isArray(v.followUps) ? v.followUps.filter((f) => typeof f === 'string').slice(0, 3) : []
    let shown: KeptShown[] = []
    if (v.shown !== undefined) {
      if (!Array.isArray(v.shown) || !v.shown.every((x) => x && typeof (x as KeptShown).name === 'string' && 'data' in (x as object))) return null
      shown = (v.shown as KeptShown[]).map((x) => ({ name: x.name, ...(x.input !== undefined ? { input: x.input } : {}), ...(x.output !== undefined ? { output: x.output } : {}), data: x.data }))
      if (shown.length && !opts.shown) return null
    }
    const tools = Array.isArray(v.tools) ? v.tools.filter((t): t is string => typeof t === 'string') : undefined
    return { source: 'cache', parts: v.parts, ...(followUps.length ? { followUps } : {}), ...(shown.length ? { shown } : {}), ...(tools ? { tools } : {}) }
  } catch { return null }
}

export const writeCached = (parts: ReadyPart[], followUps: readonly string[], more: { shown?: readonly KeptShown[]; tools?: readonly string[] } = {}) => JSON.stringify({
  v: 1, parts, ...(followUps.length ? { followUps: followUps.slice(0, 3) } : {}),
  ...(more.shown?.length ? { shown: more.shown } : {}), ...(more.tools ? { tools: [...new Set(more.tools)] } : {}),
})
