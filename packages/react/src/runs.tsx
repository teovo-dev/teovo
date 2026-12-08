import { Fragment, useCallback, useEffect, useState, type ReactNode } from 'react'
import { useAssistant } from './provider.js'

/** A run as GET …/runs lists it. */
export interface RunSummary {
  id: string; threadId: string; userId: string; model?: string; promptVersion?: string; /** The mode it answered in (the server's `modes`). */ mode?: string
  status: 'running' | 'done' | 'failed' | 'stopped'; startedAt: string; finishedAt?: string; error?: string
  rating?: 1 | -1 | null; ratingNote?: string
  /** The message it answers; older runs have only the conversation's title. */
  question?: string; title?: string | null
  usage: Partial<Record<'messages' | 'input_tokens' | 'output_tokens' | 'neurons', number>>
}
export interface RunStep {
  seq: number; type: 'tool' | 'check' | 'limit'; name: string; toolCallId?: string
  input?: unknown; output?: unknown; truncated: boolean; error?: string; durationMs: number; at?: string
}
/** A picture or file attached to the question. `available` is false once the app removed it (after `keepDays`). */
export interface RunFile { id?: string; mediaType: string; filename?: string; /** A picture kept inside the message. */ url?: string; available: boolean }
/** A card the reply made and what became of it: 'shown' is still waiting for the person. */
export interface RunCard {
  id: string; kind: string; title: string; source?: string
  status: 'shown' | 'confirmed' | 'skipped' | 'undone' | 'expired' | 'waiting_for_approval'
  /** The seq of the step that made it. */
  step?: number
  createdAt?: string; decidedBy?: string; decidedAt?: string; undoneAt?: string
  before?: unknown; after?: unknown; lines?: unknown; items?: unknown; untrustedSources?: string[]
  /** What applying it changed, in the app's words (the server's `cards[kind].changed`). */
  change?: { text: string; link?: { label: string; to: string } } | { error: string }
}
export interface RunDetail extends RunSummary {
  steps: RunStep[]; question?: string; reply?: string
  /** Pictures and files on the question. */
  files?: RunFile[]
  cards?: RunCard[]
  /** How many days the app keeps files. */
  keepDays?: number
}

export interface RunViewerProps {
  /** Runs per page. Default 30. */
  limit?: number
  /** Language for dates and numbers, e.g. 'en-IN'. Default: the browser's. */
  locale?: string
  /** Show the name the app knows a person by, instead of their user id. */
  userName?: (userId: string) => string
  className?: string
}

type Filter = { status?: RunSummary['status']; rating?: 'up' | 'down' }

const STATUS: Record<RunSummary['status'], string> = { running: 'Running', done: 'Done', failed: 'Failed', stopped: 'Stopped' }

/**
 * For an app's admin screen: every reply the assistant gave in this tenant, newest first, and for each one what it was
 * asked (with the pictures and files sent, while the app keeps them), which tools it ran with their inputs and results,
 * each card it prepared and what became of it (confirmed, skipped, undone or still waiting, by whom and when, and what
 * it changed), what a done-check refused, what it used, and a trace to download (OpenTelemetry JSON). Needs an admin (the server answers 403 otherwise) and a storage that keeps a run log.
 */
export function RunViewer(props: RunViewerProps) {
  const { request } = useAssistant()
  const [runs, setRuns] = useState<RunSummary[]>([])
  const [more, setMore] = useState(false)
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<Filter>({})
  const [open, setOpen] = useState<string>()
  const limit = props.limit ?? 30

  const load = useCallback(async (before?: string) => {
    setLoading(true)
    setError(undefined)
    const q = new URLSearchParams({ limit: String(limit), ...(before ? { before } : {}), ...(filter.status ? { status: filter.status } : {}), ...(filter.rating ? { rating: filter.rating } : {}) })
    try {
      const res = await request(`/runs?${q}`)
      const body = (await res.json().catch(() => ({}))) as { runs?: RunSummary[]; error?: string }
      if (!res.ok) throw new Error(body.error ?? 'The runs could not be loaded.')
      const page = body.runs ?? []
      setRuns((r) => (before ? [...r, ...page] : page))
      setMore(page.length === limit)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [request, limit, filter])
  useEffect(() => { void load() }, [load])

  const when = (iso: string) => new Intl.DateTimeFormat(props.locale, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso))
  const who = (id: string) => props.userName?.(id) ?? id

  return (
    <div className={`tv-runs ${props.className ?? ''}`}>
      <div className="tv-runs-filters" role="group" aria-label="Filter runs">
        <select aria-label="Status" value={filter.status ?? ''} onChange={(e) => setFilter((f) => ({ ...f, status: (e.target.value || undefined) as Filter['status'] }))}>
          <option value="">Any status</option>
          {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select aria-label="Rating" value={filter.rating ?? ''} onChange={(e) => setFilter((f) => ({ ...f, rating: (e.target.value || undefined) as Filter['rating'] }))}>
          <option value="">Any rating</option>
          <option value="down">Thumbs down</option>
          <option value="up">Thumbs up</option>
        </select>
        <button type="button" className="tv-runs-btn" onClick={() => void load()} disabled={loading}>Refresh</button>
      </div>
      {error ? <div className="tv-error" role="alert">{error}</div> : null}
      {!error && !loading && !runs.length ? <div className="tv-runs-empty">No runs yet.</div> : null}
      {runs.length ? (
        <div className="tv-runs-wrap">
          <table className="tv-runs-table">
            <thead><tr><th>When</th><th>Who</th><th>Asked</th><th className="tv-runs-sm">Model</th><th>Status</th><th className="tv-runs-sm">Tokens</th><th aria-label="Rating" /></tr></thead>
            <tbody>
              {runs.map((r) => (
                <Fragment key={r.id}>
                  <tr className={open === r.id ? 'tv-runs-open' : undefined}>
                    <td className="tv-runs-muted">{when(r.startedAt)}</td>
                    <td>{who(r.userId)}</td>
                    <td>
                      <button type="button" className="tv-runs-link" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? undefined : r.id)}>
                        {r.question || r.title || 'Untitled'}
                      </button>
                    </td>
                    <td className="tv-runs-sm tv-runs-muted">{r.model ?? '—'}</td>
                    <td><span className={`tv-runs-status tv-runs-${r.status}`}>{STATUS[r.status]}</span></td>
                    <td className="tv-runs-sm tv-runs-muted">{tokens(r.usage, props.locale)}</td>
                    <td title={r.ratingNote}>{r.rating === 1 ? '👍' : r.rating === -1 ? '👎' : ''}</td>
                  </tr>
                  {open === r.id ? <tr><td colSpan={7} className="tv-runs-detail-cell"><RunDetailView id={r.id} locale={props.locale} who={who} /></td></tr> : null}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {more ? <button type="button" className="tv-runs-btn tv-runs-more" disabled={loading} onClick={() => void load(runs.at(-1)!.startedAt)}>{loading ? 'Loading…' : 'Older runs'}</button> : null}
    </div>
  )
}

function tokens(u: RunSummary['usage'], locale?: string): string {
  const n = (u.input_tokens ?? 0) + (u.output_tokens ?? 0)
  return n ? new Intl.NumberFormat(locale).format(n) : u.neurons ? `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(u.neurons)} neurons` : '—'
}

const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2))
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const words = (key: string) => key.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase())

/**
 * A tool's input or result as people read it: plain values as text, an object as labelled rows, a list of records as
 * a table. Deeply nested parts fall back to compact JSON. The raw JSON is a toggle away.
 */
export function ReadableValue({ value, locale, depth = 0 }: { value: unknown; locale?: string; depth?: number }): ReactNode {
  if (value === null || value === undefined) return <span className="tv-runs-muted">—</span>
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number') return new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }).format(value)
  if (typeof value === 'string') return <span className="tv-runs-text">{value}</span>
  if (depth >= 3) return <code className="tv-runs-code">{JSON.stringify(value)}</code>
  if (Array.isArray(value)) {
    if (!value.length) return <span className="tv-runs-muted">None</span>
    const rows = value.slice(0, 50)
    const keys = rows.every(isRecord) ? [...new Set(rows.flatMap((r) => Object.keys(r as Record<string, unknown>)))] : []
    if (keys.length && keys.length <= 8) {
      return (
        <div className="tv-runs-table-wrap">
          <table className="tv-runs-values">
            <thead><tr>{keys.map((k) => <th key={k}>{words(k)}</th>)}</tr></thead>
            <tbody>{rows.map((r, i) => <tr key={i}>{keys.map((k) => <td key={k}><ReadableValue value={(r as Record<string, unknown>)[k]} locale={locale} depth={depth + 1} /></td>)}</tr>)}</tbody>
          </table>
          {value.length > rows.length ? <div className="tv-runs-muted">and {value.length - rows.length} more</div> : null}
        </div>
      )
    }
    return <ol className="tv-runs-list">{rows.map((r, i) => <li key={i}><ReadableValue value={r} locale={locale} depth={depth + 1} /></li>)}{value.length > rows.length ? <li className="tv-runs-muted">and {value.length - rows.length} more</li> : null}</ol>
  }
  if (isRecord(value)) {
    const entries = Object.entries(value)
    if (!entries.length) return <span className="tv-runs-muted">Nothing</span>
    return <dl className="tv-runs-kv">{entries.map(([k, v]) => <Fragment key={k}><dt>{words(k)}</dt><dd><ReadableValue value={v} locale={locale} depth={depth + 1} /></dd></Fragment>)}</dl>
  }
  return String(value)
}

/** A step's input or result: readable, with its raw JSON behind a toggle. */
function StepValue({ label, value, locale }: { label: string; value: unknown; locale?: string }) {
  const [raw, setRaw] = useState(false)
  return (
    <div className="tv-runs-value">
      <div className="tv-runs-label">
        {label}
        <button type="button" className="tv-runs-toggle" aria-pressed={raw} onClick={() => setRaw(!raw)}>{raw ? 'Readable' : 'Raw JSON'}</button>
      </div>
      {raw ? <pre>{show(value)}</pre> : <div className="tv-runs-readable"><ReadableValue value={value} locale={locale} /></div>}
    </div>
  )
}

const CARD_STATUS: Record<RunCard['status'], string> = {
  shown: 'Still waiting', confirmed: 'Confirmed', skipped: 'Skipped', undone: 'Undone', expired: 'Expired', waiting_for_approval: 'Waiting for approval',
}

/** One card the reply made: its outcome, who decided it and when, and what it changed. */
function CardOutcome({ card, locale, who }: { card: RunCard; locale?: string; who: (id: string) => string }) {
  const { runAction } = useAssistant()
  const when = (iso?: string) => (iso ? new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso)) : '')
  const by = card.decidedBy ? ` by ${who(card.decidedBy)}` : ''
  const outcome = card.status === 'confirmed' ? `Confirmed${by}${card.decidedAt ? `, ${when(card.decidedAt)}` : ''}`
    : card.status === 'undone' ? `Confirmed${by}${card.decidedAt ? `, ${when(card.decidedAt)}` : ''}; undone${card.undoneAt ? ` ${when(card.undoneAt)}` : ''}`
    : card.status === 'skipped' ? `Skipped${by}${card.decidedAt ? `, ${when(card.decidedAt)}` : ''}`
    : card.status === 'waiting_for_approval' ? `Waiting for approval${card.decidedBy ? `, asked by ${who(card.decidedBy)}` : ''}`
    : card.status === 'expired' ? 'Expired before anyone decided'
    : 'Still waiting: nobody confirmed or skipped it'
  const change = card.change
  return (
    <div className={`tv-runs-card tv-runs-card-${card.status}`} aria-label={`Card: ${card.title}`}>
      <div className="tv-runs-card-head">
        <span className="tv-runs-card-title">{card.title}</span>
        <span className={`tv-runs-status tv-runs-card-status`}>{CARD_STATUS[card.status]}</span>
      </div>
      <div className="tv-runs-muted">{outcome}</div>
      {card.untrustedSources?.length ? <div className="tv-runs-muted">Prepared after reading outside text: {card.untrustedSources.join(', ')}</div> : null}
      {change && 'text' in change ? (
        <div className="tv-runs-change">
          <span className="tv-runs-label-inline">What it changed</span> <span className="tv-runs-text">{change.text}</span>
          {change.link ? <> <button type="button" className="tv-runs-link" onClick={() => runAction({ label: change.link!.label, action: 'navigate', args: { to: change.link!.to } })}>{change.link.label}</button></> : null}
        </div>
      ) : change ? <div className="tv-error">{change.error}</div> : null}
      {card.before !== undefined || card.after !== undefined ? (
        <div className="tv-runs-card-diff">
          {card.before !== undefined ? <StepValue label="Before" value={card.before} locale={locale} /> : null}
          {card.after !== undefined ? <StepValue label={card.status === 'confirmed' || card.status === 'undone' ? 'After (as the card showed it)' : 'After'} value={card.after} locale={locale} /> : null}
        </div>
      ) : null}
      {card.lines !== undefined ? <StepValue label="Lines" value={card.lines} locale={locale} /> : null}
      {card.items !== undefined ? <StepValue label="Items" value={card.items} locale={locale} /> : null}
    </div>
  )
}

/** The pictures and files sent with the question, as thumbnails that open full size; says when one is gone. */
function RunFiles({ runId, files, keepDays }: { runId: string; files: RunFile[]; keepDays?: number }) {
  const { request } = useAssistant()
  const [urls, setUrls] = useState<Record<number, string>>({})
  const [failed, setFailed] = useState<Record<number, boolean>>({})
  const [big, setBig] = useState<number>()
  useEffect(() => {
    let live = true
    const made: string[] = []
    files.forEach((f, i) => {
      if (!f.available || !f.id) return
      void request(`/runs/${runId}/files/${f.id}`).then(async (res) => {
        if (!res.ok) throw new Error()
        const u = URL.createObjectURL(await res.blob())
        made.push(u)
        if (live) setUrls((x) => ({ ...x, [i]: u }))
      }).catch(() => { if (live) setFailed((x) => ({ ...x, [i]: true })) })
    })
    return () => { live = false; for (const u of made) URL.revokeObjectURL(u) }
  }, [files, runId, request])
  useEffect(() => {
    if (big === undefined) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setBig(undefined) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [big])
  const gone = `No longer kept${keepDays ? `: files are removed after ${keepDays} days` : ''}`
  const src = (i: number) => urls[i] ?? files[i]!.url
  return (
    <div className="tv-runs-files" aria-label="Files sent">
      {files.map((f, i) => {
        const name = f.filename ?? (f.mediaType.startsWith('image/') ? 'Picture' : 'File')
        const picture = f.mediaType.startsWith('image/') && f.mediaType !== 'image/svg+xml'
        if (!f.available || failed[i]) return <div key={i} className="tv-runs-file tv-runs-file-gone" title={gone}><span>{name}</span><span className="tv-runs-muted">{gone}</span></div>
        if (!src(i)) return <div key={i} className="tv-runs-file"><span className="tv-runs-muted">Loading {name}…</span></div>
        return picture ? (
          <button key={i} type="button" className="tv-runs-file tv-runs-thumb" onClick={() => setBig(i)} aria-label={`Open ${name} full size`}>
            <img src={src(i)} alt={name} />
          </button>
        ) : <a key={i} className="tv-runs-file" href={src(i)} download={f.filename ?? 'file'}>{name} ({f.mediaType})</a>
      })}
      {big !== undefined && src(big) ? (
        <div className="tv-runs-lightbox" role="dialog" aria-modal="true" aria-label={files[big]!.filename ?? 'Picture'} onClick={() => setBig(undefined)}>
          <img src={src(big)} alt={files[big]!.filename ?? 'Picture'} onClick={(e) => e.stopPropagation()} />
          <button type="button" className="tv-runs-btn tv-runs-lightbox-close" onClick={() => setBig(undefined)}>Close</button>
        </div>
      ) : null}
    </div>
  )
}

/** One run: question with its files, reply, steps in order with the cards they made, and the trace download. */
function RunDetailView({ id, locale, who }: { id: string; locale?: string; who: (id: string) => string }) {
  const { request } = useAssistant()
  const [run, setRun] = useState<RunDetail>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let live = true
    void request(`/runs/${id}`).then(async (res) => {
      const body = (await res.json().catch(() => ({}))) as { run?: RunDetail; error?: string }
      if (!live) return
      if (res.ok && body.run) setRun(body.run)
      else setError(body.error ?? 'This run could not be loaded.')
    }).catch(() => { if (live) setError('This run could not be loaded.') })
    return () => { live = false }
  }, [id, request])

  const download = async () => {
    const res = await request(`/runs/${id}/trace`)
    if (!res.ok) { setError('The trace could not be downloaded.'); return }
    const url = URL.createObjectURL(await res.blob())
    const a = document.createElement('a')
    a.href = url
    a.download = `teovo-run-${id}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  if (error) return <div className="tv-error" role="alert">{error}</div>
  if (!run) return <div className="tv-runs-muted">Loading…</div>
  const ms = run.finishedAt ? Date.parse(run.finishedAt) - Date.parse(run.startedAt) : undefined
  const num = (n: number) => new Intl.NumberFormat(locale).format(n)
  const cards = run.cards ?? []
  const byStep = new Map<number, RunCard[]>()
  for (const c of cards) if (c.step !== undefined) byStep.set(c.step, [...(byStep.get(c.step) ?? []), c])
  const loose = cards.filter((c) => c.step === undefined || !run.steps.some((s) => s.seq === c.step))
  return (
    <div className="tv-runs-detail">
      <dl className="tv-runs-facts">
        {run.question || run.files?.length ? (
          <><dt>Asked</dt><dd>{run.question}{run.files?.length ? <RunFiles runId={run.id} files={run.files} keepDays={run.keepDays} /> : null}</dd></>
        ) : null}
        {run.reply ? <><dt>Reply</dt><dd className="tv-runs-reply">{run.reply}</dd></> : null}
        {run.error ? <><dt>Error</dt><dd className="tv-error">{run.error}</dd></> : null}
        {run.ratingNote ? <><dt>Feedback</dt><dd>{run.rating === -1 ? '👎 ' : '👍 '}{run.ratingNote}</dd></> : null}
        {cards.length ? <><dt>Cards</dt><dd>{cardTally(cards)}</dd></> : null}
        <dt>Used</dt>
        <dd>
          {[ms !== undefined ? `${(ms / 1000).toFixed(1)} s` : null, run.model, run.mode ? `${run.mode} mode` : null, run.usage.input_tokens ? `${num(run.usage.input_tokens)} tokens in` : null,
            run.usage.output_tokens ? `${num(run.usage.output_tokens)} out` : null, run.usage.neurons ? `${num(run.usage.neurons)} neurons` : null,
            run.promptVersion ? `instructions ${run.promptVersion}` : null].filter(Boolean).join(' · ')}
        </dd>
      </dl>
      {run.steps.length ? (
        <ol className="tv-runs-steps" aria-label="Steps">
          {run.steps.map((s) => (
            <li key={s.seq} className={s.type === 'check' || s.type === 'limit' ? 'tv-runs-step-check' : s.error ? 'tv-runs-step-failed' : undefined}>
              <details>
                <summary>
                  <span className="tv-runs-step-name">{s.type === 'check' ? `Refused by ${s.name}` : s.type === 'limit' ? `Reached the reply's ${s.name} limit` : s.name === 'memories' && !s.toolCallId ? 'Given what it remembers' : s.name}</span>
                  <span className="tv-runs-muted">{s.type === 'check' || s.type === 'limit' ? s.error : s.error ? `Failed: ${s.error}` : `${num(s.durationMs)} ms`}</span>
                </summary>
                {s.input !== undefined ? <StepValue label={s.type === 'check' ? 'Refused reply' : 'Input'} value={s.input} locale={locale} /> : null}
                {s.output !== undefined ? <StepValue label={`Result${s.truncated ? ' (cut in the log)' : ''}`} value={s.output} locale={locale} /> : null}
              </details>
              {byStep.get(s.seq)?.map((c) => <CardOutcome key={c.id} card={c} locale={locale} who={who} />)}
            </li>
          ))}
        </ol>
      ) : <div className="tv-runs-muted">No tool steps: the model answered straight away.</div>}
      {loose.length ? (
        <div className="tv-runs-loose" aria-label="Other cards">
          <div className="tv-runs-label">Cards from forms and lists</div>
          {loose.map((c) => <CardOutcome key={c.id} card={c} locale={locale} who={who} />)}
        </div>
      ) : null}
      <button type="button" className="tv-runs-btn" onClick={() => void download()}>Download trace</button>
    </div>
  )
}

/** "2 cards: 1 confirmed, 1 still waiting". */
function cardTally(cards: RunCard[]): string {
  const n = new Map<string, number>()
  for (const c of cards) n.set(CARD_STATUS[c.status].toLowerCase(), (n.get(CARD_STATUS[c.status].toLowerCase()) ?? 0) + 1)
  return `${cards.length} card${cards.length === 1 ? '' : 's'}: ${[...n].map(([k, v]) => `${v} ${k}`).join(', ')}`
}
