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

/** Where cached answers are kept. Values are JSON text. A store shared by every server (KV, Redis) fits as it is. */
export interface AnswerStore {
  get(key: string): Promise<string | null | undefined> | string | null | undefined
  /** Keep `value` under `key` for `seconds`. */
  set(key: string, value: string, seconds: number): Promise<unknown> | unknown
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
}

type ReadyPart = { type: 'text'; text: string } | { type: 'data-view' | 'data-action' | 'data-sources'; data: unknown }

/** A reply that is ready before any model is called. Plain data: it rides in a queued run's job. */
export interface Ready {
  source: 'app' | 'cache'
  parts: ReadyPart[]
  followUps?: string[]
  /** The source of outside text the words include (AppAnswer.untrusted). */
  outside?: string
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

/** The default store: this process's memory, oldest out first. */
export function memoryAnswers(max = 2000): AnswerStore {
  const kept = new Map<string, { value: string; until: number }>()
  return {
    get(key) {
      const hit = kept.get(key)
      if (!hit) return null
      if (hit.until <= Date.now()) { kept.delete(key); return null }
      return hit.value
    },
    set(key, value, seconds) {
      kept.delete(key)
      kept.set(key, { value, until: Date.now() + seconds * 1000 })
      while (kept.size > Math.max(1, max)) kept.delete(kept.keys().next().value!)
    },
  }
}

/** The same question however it was typed: case, spacing and the mark at its end don't matter. */
export const sameQuestion = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim().replace(/[\s?!.。？！]+$/u, '')

/**
 * The key an answer is kept under: everything the answer may depend on. Who may share it (by `share`) and their
 * role (tools differ by role), the question, the screen they asked from, the tenant's settings, the prompt version
 * and whatever the app adds. Hashed, so a store never holds the question or an id in its keys.
 */
export async function cacheKey(k: { share: 'person' | 'tenant' | 'everyone'; identity: Identity; text: string; page?: Page; extra?: string; settings: unknown; version?: string }): Promise<string> {
  const who = k.share === 'everyone' ? [] : k.share === 'tenant' ? [k.identity.tenantId] : [k.identity.tenantId, k.identity.userId]
  const page = k.page ? [k.page.path ?? '', k.page.record ?? null, k.page.state ?? null] : null
  const all = JSON.stringify([k.share, who, k.identity.role, sameQuestion(k.text), page, k.extra ?? '', k.settings ?? null, k.version ?? ''])
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(all))
  return `teovo:answer:${[...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')}`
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

/** A kept answer read back. Anything that isn't one (another version, a damaged value) is no hit. */
export function readCached(value: string | null | undefined): Ready | null {
  if (!value) return null
  try {
    const v = JSON.parse(value) as { v?: number; parts?: ReadyPart[]; followUps?: string[] }
    if (v.v !== 1 || !Array.isArray(v.parts) || !v.parts.length) return null
    if (!v.parts.every((p) => p && CACHED_TYPES.has(p.type) && (p.type === 'text' ? typeof p.text === 'string' : 'data' in p))) return null
    // A button kept by an older version, or put in the store by something else, still opens only the app's own pages.
    if (v.parts.some((p) => p.type === 'data-action' && !appAction(p.data as Action))) return null
    const followUps = Array.isArray(v.followUps) ? v.followUps.filter((f) => typeof f === 'string').slice(0, 3) : []
    return { source: 'cache', parts: v.parts, ...(followUps.length ? { followUps } : {}) }
  } catch { return null }
}

export const writeCached = (parts: ReadyPart[], followUps: readonly string[]) => JSON.stringify({ v: 1, parts, ...(followUps.length ? { followUps: followUps.slice(0, 3) } : {}) })
