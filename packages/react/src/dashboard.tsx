import { useCallback, useEffect, useState } from 'react'
import { useAssistant } from './provider.js'
import type { Formats } from './types.js'
import { defaultViews } from './views.js'

/** What GET …/dashboard answers (see Dashboard in @teovo/server). */
export interface DashboardData {
  from: string; to: string
  days: { day: string; replies: number; failed: number; people: number; tokens: number }[]
  totals: { replies: number; failed: number; stopped: number; people: number; inputTokens: number; cachedInputTokens?: number; outputTokens: number; neurons: number }
  models: { model: string; inputTokens: number; outputTokens: number; neurons: number }[]
  questions: { text: string; count: number }[]
  ratings: { up: number; down: number; notes: { runId: string; question?: string; note: string; at: string }[] }
  cards: Record<'proposed' | 'confirmed' | 'skipped' | 'undone' | 'expired', number>
  misses: { userId: string; question: string; reason: string; at?: string }[]
  truncated: boolean
}

export interface UsageDashboardProps {
  /** The periods to choose from, in days. Default [7, 30, 90]; the first is shown first. */
  periods?: number[]
  /** Language for dates and numbers, e.g. 'en-IN'. Default: the browser's. */
  locale?: string
  className?: string
}

/**
 * For an app's admin screen: how much the assistant is used (replies, people, tokens per day and per model), what
 * people ask most, what it couldn't answer, how replies were rated, and what became of the changes it prepared.
 * Needs an admin (the server answers 403 otherwise) and a storage that keeps a run log.
 */
export function UsageDashboard(props: UsageDashboardProps) {
  const { request } = useAssistant()
  const periods = props.periods?.length ? props.periods : [7, 30, 90]
  const [days, setDays] = useState(periods[0]!)
  const [data, setData] = useState<DashboardData>()
  const [error, setError] = useState<string>()
  const load = useCallback(async () => {
    setError(undefined)
    try {
      const res = await request(`/dashboard?days=${days}`)
      const body = (await res.json().catch(() => ({}))) as { dashboard?: DashboardData; error?: string }
      if (!res.ok || !body.dashboard) throw new Error(body.error ?? 'The dashboard could not be loaded.')
      setData(body.dashboard)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }, [request, days])
  useEffect(() => { void load() }, [load])

  const n = (v: number) => new Intl.NumberFormat(props.locale).format(v)
  const short = (v: number) => new Intl.NumberFormat(props.locale, { notation: 'compact', maximumFractionDigits: 1 }).format(v)
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—')
  const Chart = defaultViews.chart!
  const t = data?.totals
  const decided = data ? data.cards.confirmed + data.cards.skipped + data.cards.expired : 0

  return (
    <div className={`tv-runs tv-dash ${props.className ?? ''}`}>
      <div className="tv-runs-filters" role="group" aria-label="Period">
        {periods.map((p) => (
          <button key={p} type="button" className="tv-runs-btn" aria-pressed={p === days} onClick={() => setDays(p)}>Last {p} days</button>
        ))}
      </div>
      {error ? <div className="tv-error" role="alert">{error}</div> : null}
      {!data && !error ? <div className="tv-runs-empty">Loading…</div> : null}
      {data && t ? (
        <>
          {data.truncated ? <div className="tv-dash-note" role="note">Very busy period: these numbers cover its most recent part only.</div> : null}
          <div className="tv-dash-tiles">
            <Tile label="Replies" value={n(t.replies)} sub={t.failed ? `${n(t.failed)} failed (${pct(t.failed, t.replies)})` : 'none failed'} />
            <Tile label="People" value={n(t.people)} sub={t.replies && t.people ? `${(t.replies / t.people).toFixed(1)} replies each` : ''} />
            <Tile label="Tokens" value={short(t.inputTokens + t.outputTokens)} sub={`${short(t.inputTokens)} in${t.cachedInputTokens ? ` (${short(t.cachedInputTokens)} cached)` : ''} · ${short(t.outputTokens)} out`} />
            <Tile label="Rated" value={`${n(data.ratings.up)} 👍 · ${n(data.ratings.down)} 👎`} sub={data.ratings.up + data.ratings.down ? `${pct(data.ratings.up, data.ratings.up + data.ratings.down)} good` : 'no ratings yet'} />
            <Tile label="Changes" value={n(data.cards.proposed)} sub={decided ? `${pct(data.cards.confirmed, decided)} confirmed${data.cards.undone ? `, ${n(data.cards.undone)} undone` : ''}` : 'none decided yet'} />
          </div>
          {t.replies ? (
            <Chart current={false} ask={() => {}} submit={async () => {}} formats={props.locale ? ({ locale: props.locale } as Formats) : undefined}
              part={{ id: 'dash', view: 'chart', data: { title: 'Replies per day', type: 'bar', x: { key: 'day', label: 'Day', format: 'date' }, series: [{ key: 'replies', label: 'Replies' }, { key: 'failed', label: 'Failed' }], rows: data.days } }} />
          ) : <div className="tv-runs-empty">No replies in this period.</div>}
          <div className="tv-dash-grid">
            <section aria-label="Asked most">
              <h3>Asked most</h3>
              {data.questions.length ? <ol className="tv-dash-list">{data.questions.map((q) => <li key={q.text}><span>{q.text}</span><b>{n(q.count)}×</b></li>)}</ol>
                : <p className="tv-runs-empty">No question asked more than once yet.</p>}
            </section>
            <section aria-label="Couldn't help">
              <h3>Couldn’t help</h3>
              {data.misses.length ? <ul className="tv-dash-list">{data.misses.map((m, i) => <li key={i}><span>{m.question}</span><small>{m.reason}</small></li>)}</ul>
                : <p className="tv-runs-empty">Nothing it couldn’t answer.</p>}
            </section>
            <section aria-label="Thumbs down">
              <h3>Thumbs down</h3>
              {data.ratings.notes.length ? <ul className="tv-dash-list">{data.ratings.notes.map((r) => <li key={r.runId}><span>“{r.note}”</span>{r.question ? <small>on: {r.question}</small> : null}</li>)}</ul>
                : <p className="tv-runs-empty">No notes with a thumbs down.</p>}
            </section>
            <section aria-label="Models">
              <h3>Models</h3>
              {data.models.length ? (
                <ul className="tv-dash-list">{data.models.map((m) => <li key={m.model}><span>{m.model}</span><b>{m.neurons && !m.inputTokens ? `${short(m.neurons)} neurons` : `${short(m.inputTokens + m.outputTokens)} tokens`}</b></li>)}</ul>
              ) : <p className="tv-runs-empty">No model use yet.</p>}
            </section>
          </div>
        </>
      ) : null}
    </div>
  )
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="tv-dash-tile">
      <div className="tv-dash-label">{label}</div>
      <div className="tv-dash-value">{value}</div>
      {sub ? <div className="tv-dash-sub">{sub}</div> : null}
    </div>
  )
}
