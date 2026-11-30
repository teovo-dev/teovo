// The admin dashboard: how much the assistant is used, what people ask most, what it couldn't do, how replies were
// rated and what happened to the changes it prepared. Storage hands over the period's rows; the numbers are made here,
// the same way for every store.
import type { CardEventKind, Miss, RunStatus, Unit } from './storage.js'

/** One period's raw rows for a tenant, newest first, from storage.dashboardRows. */
export interface DashboardRows {
  runs: { id: string; userId: string; status: RunStatus; startedAt: string; question?: string; rating?: 1 | -1 | null; ratingNote?: string }[]
  usage: { model: string; unit: Unit; amount: number; at: string }[]
  cardEvents: { event: CardEventKind }[]
  misses: Miss[]
  /** True when the store stopped at its row limit, so the numbers cover only the newest part of the period. */
  truncated?: boolean
}

export interface Dashboard {
  from: string
  to: string
  /** One entry per day of the period, in the tenant's time zone, oldest first, days with nothing included. */
  days: { day: string; replies: number; failed: number; people: number; tokens: number }[]
  totals: { replies: number; failed: number; stopped: number; people: number; inputTokens: number; cachedInputTokens: number; outputTokens: number; neurons: number }
  /** Tokens per model, most used first. */
  models: { model: string; inputTokens: number; outputTokens: number; neurons: number }[]
  /** The questions asked most (same words, any case), with how many times. */
  questions: { text: string; count: number }[]
  ratings: { up: number; down: number; notes: { runId: string; question?: string; note: string; at: string }[] }
  cards: Record<CardEventKind, number>
  /** The newest questions the assistant couldn't answer or do. */
  misses: Miss[]
  truncated: boolean
}

const dayIn = (iso: string, timeZone: string) => {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso)) } catch { return iso.slice(0, 10) }
}
const sameQuestion = (q: string) => q.toLowerCase().replace(/\s+/g, ' ').replace(/[\s?.!]+$/, '').trim()

/** The dashboard for `days` days up to `now`, from the period's rows. */
export function dashboard(rows: DashboardRows, opts: { days: number; timeZone?: string; now?: Date }): Dashboard {
  const tz = opts.timeZone ?? 'UTC'
  const now = opts.now ?? new Date()
  const from = new Date(now.getTime() - opts.days * 86_400_000)
  const days = new Map<string, { replies: number; failed: number; people: Set<string>; tokens: number }>()
  for (let i = opts.days - 1; i >= 0; i--) days.set(dayIn(new Date(now.getTime() - i * 86_400_000).toISOString(), tz), { replies: 0, failed: 0, people: new Set(), tokens: 0 })
  const day = (iso: string) => days.get(dayIn(iso, tz))

  const people = new Set<string>()
  const totals = { replies: 0, failed: 0, stopped: 0, people: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, neurons: 0 }
  const asked = new Map<string, { text: string; count: number }>()
  const ratings: Dashboard['ratings'] = { up: 0, down: 0, notes: [] }
  for (const r of rows.runs) {
    totals.replies++
    if (r.status === 'failed') totals.failed++
    if (r.status === 'stopped') totals.stopped++
    people.add(r.userId)
    const d = day(r.startedAt)
    if (d) { d.replies++; if (r.status === 'failed') d.failed++; d.people.add(r.userId) }
    if (r.question?.trim()) {
      const key = sameQuestion(r.question)
      const q = asked.get(key) ?? { text: r.question.replace(/\s+/g, ' ').trim().slice(0, 200), count: 0 }
      q.count++
      asked.set(key, q)
    }
    if (r.rating === 1) ratings.up++
    if (r.rating === -1) {
      ratings.down++
      if (r.ratingNote?.trim() && ratings.notes.length < 10) ratings.notes.push({ runId: r.id, ...(r.question ? { question: r.question } : {}), note: r.ratingNote.trim(), at: r.startedAt })
    }
  }
  totals.people = people.size

  const models = new Map<string, Dashboard['models'][number]>()
  for (const u of rows.usage) {
    if (u.unit === 'messages') continue
    const m = models.get(u.model) ?? { model: u.model, inputTokens: 0, outputTokens: 0, neurons: 0 }
    const amount = Number(u.amount) || 0
    if (u.unit === 'input_tokens') { m.inputTokens += amount; totals.inputTokens += amount }
    if (u.unit === 'output_tokens') { m.outputTokens += amount; totals.outputTokens += amount }
    if (u.unit === 'neurons') { m.neurons += amount; totals.neurons += amount }
    // Cached tokens are part of the input tokens: counted apart, never added to the day's tokens again.
    if (u.unit === 'cached_input_tokens') { totals.cachedInputTokens += amount; continue }
    models.set(u.model, m)
    const d = day(u.at)
    if (d && u.unit !== 'neurons') d.tokens += amount
  }

  const cards: Dashboard['cards'] = { proposed: 0, confirmed: 0, skipped: 0, undone: 0, expired: 0 }
  for (const e of rows.cardEvents) if (e.event in cards) cards[e.event]++

  return {
    from: from.toISOString(), to: now.toISOString(),
    days: [...days].map(([d, v]) => ({ day: d, replies: v.replies, failed: v.failed, people: v.people.size, tokens: v.tokens })),
    totals,
    models: [...models.values()].sort((a, b) => b.inputTokens + b.outputTokens + b.neurons - (a.inputTokens + a.outputTokens + a.neurons)),
    questions: [...asked.values()].filter((q) => q.count > 1).sort((a, b) => b.count - a.count).slice(0, 10),
    ratings, cards,
    misses: rows.misses.slice(0, 10),
    truncated: rows.truncated === true,
  }
}
