import { useMemo, useState, type FormEvent, type ReactNode } from 'react'
import type { Formats, TeovoMessage } from './types.js'
import { Html } from './html.js'
import type { Download } from './frame.js'

export type Cell = string | number | boolean | null

export interface ViewPart<D = any> { id: string; view: string; data: D; submitted?: string; values?: Record<string, Cell | number[]>
  /** The reply read outside text before this view (customer notes, uploads, the web). */
  outside?: boolean }

/** What a view component gets. `ask` sends text as the user's next message; `submit` sends a form. */
export interface ViewProps<D = any> {
  part: ViewPart<D>
  /** False once the conversation has moved on past this reply (e.g. a choice was already made). */
  current: boolean
  ask: (text: string) => void
  submit: (values: Record<string, Cell | number[]>) => Promise<void>
  /** The tenant's formats for this reply, when the server sent them. */
  formats?: Formats
  /** True when drawn in the full-screen viewer: fill the room it has (a drawing takes the full height). */
  expanded?: boolean
}

export type CellFormat = 'text' | 'number' | 'money' | 'date'

/** Write a value the way the tenant does: ₹1,250.00, 27 Nov 2026. Falls back to the value as text. */
export function formatValue(v: Cell | undefined, format: CellFormat | undefined, f: Formats | undefined): string {
  if (v === null || v === undefined || v === '') return '—'
  const locale = f?.locale
  try {
    if (format === 'money' && typeof v === 'number') return new Intl.NumberFormat(locale, { style: 'currency', currency: f?.currency ?? 'USD' }).format(v)
    if (format === 'number' && typeof v === 'number') return new Intl.NumberFormat(locale).format(v)
    if (format === 'date' && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) {
      // A bare date is a calendar day, not a moment: draw it in UTC so it never shifts a day.
      const tz = v.length === 10 ? 'UTC' : f?.timeZone
      return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: tz }).format(new Date(v.length === 10 ? `${v}T00:00:00Z` : v))
    }
  } catch { /* fall through to plain text */ }
  return String(v)
}

export type ViewComponent<D = any> = (props: ViewProps<D>) => ReactNode

/**
 * A view with options, for AssistantPanel's `views`: how it is drawn, and what its frame offers.
 * `views={{ picture: { draw: Picture, export: (d) => [{ label: 'JPG', file: () => fetchPicture(d.id) }] } }}`
 */
export interface ViewEntry<D = any> {
  /** How to draw it. Omit to keep Teovo's own drawing of a built-in view. */
  draw?: ViewComponent<D>
  /** A Full screen button on it, drawing it again with `expanded`. Default true (false for choices and forms). */
  expand?: boolean
  /**
   * What Download offers, made from the view's data when the person picks it. Default: Teovo's own files for the
   * built-in views, and for an app's view a picture of what it shows. false: no Download on it.
   */
  export?: ((data: D) => Download[]) | false
}

function Choices({ part, current, ask }: ViewProps<{ question: string; options: { label: string }[] }>) {
  return (
    <div className="tv-view tv-choices" role="group" aria-label={part.data.question}>
      <div className="tv-view-title">{part.data.question}</div>
      <div className="tv-choices-options">
        {part.data.options.map((o) => <button key={o.label} type="button" disabled={!current} onClick={() => ask(o.label)}>{o.label}</button>)}
      </div>
    </div>
  )
}

export interface TableData { title?: string; columns: { key: string; label: string; format?: CellFormat }[]; rows: Record<string, Cell>[]; pick?: { kind: string; label?: string } }

function Table({ part, formats, submit }: ViewProps<TableData>) {
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null)
  // Rows keep their place in the table as sent (`at`), which is what a tick list reports back.
  const rows = useMemo(() => {
    const all = part.data.rows.map((r, at) => ({ r, at }))
    if (!sort) return all
    return all.sort((a, b) => {
      const x = a.r[sort.key], y = b.r[sort.key]
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''))
      return c * sort.dir
    })
  }, [part.data.rows, sort])
  const pick = part.data.pick
  const sent = Boolean(part.submitted)
  const [ticked, setTicked] = useState<Set<number>>(() => new Set(Array.isArray(part.values?.rows) ? part.values.rows : []))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const first = part.data.columns[0]!
  const toggle = (at: number) => setTicked((t) => { const n = new Set(t); if (n.has(at)) n.delete(at); else n.add(at); return n })
  const all = ticked.size === part.data.rows.length
  async function send() {
    setBusy(true)
    setError(undefined)
    try { await submit({ rows: [...ticked].sort((a, b) => a - b) }) } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  return (
    <div className="tv-view tv-table">
      {part.data.title ? <div className="tv-view-title">{part.data.title}</div> : null}
      <table>
        <thead><tr>
          {pick ? (
            <th scope="col" className="tv-pick">
              <input type="checkbox" aria-label="Tick all" checked={all} disabled={sent}
                onChange={() => setTicked(all ? new Set() : new Set(part.data.rows.map((_, i) => i)))} />
            </th>
          ) : null}
          {part.data.columns.map((c) => (
            <th key={c.key} scope="col" aria-sort={sort?.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
              <button type="button" onClick={() => setSort((s) => ({ key: c.key, dir: s?.key === c.key && s.dir === 1 ? -1 : 1 }))}>{c.label}</button>
            </th>
          ))}
        </tr></thead>
        <tbody>{rows.map(({ r, at }) => (
          <tr key={at} aria-selected={pick ? ticked.has(at) : undefined}>
            {pick ? (
              <td className="tv-pick">
                <input type="checkbox" aria-label={`Tick ${formatValue(r[first.key], first.format, formats)}`} checked={ticked.has(at)} disabled={sent} onChange={() => toggle(at)} />
              </td>
            ) : null}
            {part.data.columns.map((c) => <td key={c.key} data-format={c.format}>{formatValue(r[c.key], c.format, formats)}</td>)}
          </tr>
        ))}</tbody>
      </table>
      {pick ? (
        <div className="tv-pick-bar">
          {error ? <div className="tv-error" role="alert">{error}</div> : null}
          {sent ? <div className="tv-card-done">Sent</div> : (
            // Like a form's, the button only prepares a card: the change waits for Confirm.
            <button type="button" disabled={busy || !ticked.size} onClick={() => void send()}>
              {`${pick.label?.trim() || 'Continue'}${ticked.size ? ` (${ticked.size})` : ''}`}
            </button>
          )}
        </div>
      ) : null}
    </div>
  )
}

export type Tile = { label: string; value: number | string; format?: 'number' | 'money' | 'percent' | 'text'; change?: number; note?: string }
function Tiles({ part, formats }: ViewProps<{ title?: string; tiles: Tile[] }>) {
  const value = (t: Tile) => (t.format === 'percent' && typeof t.value === 'number'
    ? `${new Intl.NumberFormat(formats?.locale, { maximumFractionDigits: 1 }).format(t.value)}%`
    : formatValue(t.value, t.format === 'money' || t.format === 'number' ? t.format : 'text', formats))
  const pct = (n: number) => new Intl.NumberFormat(formats?.locale, { maximumFractionDigits: 1 }).format(Math.abs(n))
  return (
    <div className="tv-view tv-tiles" role="group" aria-label={part.data.title ?? 'Key numbers'}>
      {part.data.title ? <div className="tv-view-title">{part.data.title}</div> : null}
      <div className="tv-tiles-grid">
        {part.data.tiles.map((t) => (
          <div key={t.label} className="tv-tile">
            <div className="tv-tile-label">{t.label}</div>
            <div className="tv-tile-value">{value(t)}</div>
            {t.change !== undefined ? (
              <div className="tv-tile-change" data-dir={t.change > 0 ? 'up' : t.change < 0 ? 'down' : 'flat'}>
                {t.change > 0 ? '▲' : t.change < 0 ? '▼' : '='} {pct(t.change)}%{t.note ? <span className="tv-tile-note"> {t.note}</span> : null}
              </div>
            ) : t.note ? <div className="tv-tile-note">{t.note}</div> : null}
          </div>
        ))}
      </div>
    </div>
  )
}

function Record({ part, formats }: ViewProps<{ title: string; fields: { label: string; value: Cell; format?: CellFormat }[] }>) {
  return (
    <div className="tv-view tv-record" role="group" aria-label={part.data.title}>
      <div className="tv-view-title">{part.data.title}</div>
      <dl>{part.data.fields.map((f) => <div key={f.label}><dt>{f.label}</dt><dd>{formatValue(f.value, f.format, formats)}</dd></div>)}</dl>
    </div>
  )
}

interface FormField { name: string; label: string; type?: 'text' | 'number' | 'date' | 'select'; value?: string | number | null; options?: string[]; required?: boolean }

// The button always says Continue, whatever the model asked for ("Record expense" would claim it is done): sending
// the form only prepares a card, which the user then confirms.
function Form({ part, submit }: ViewProps<{ title: string; fields: FormField[]; submit: { label?: string } }>) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(part.data.fields.map((f) => [f.name, String(part.values?.[f.name] ?? f.value ?? '')])))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const sent = Boolean(part.submitted)
  async function send(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(undefined)
    try { await submit(values) } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }
  return (
    <form className="tv-view tv-form" aria-label={part.data.title} onSubmit={send}>
      <div className="tv-view-title">{part.data.title}</div>
      {part.data.fields.map((f) => (
        <label key={f.name}>
          <span>{f.label}{f.required ? ' *' : ''}</span>
          {f.type === 'select' ? (
            <select value={values[f.name]} disabled={sent} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}>
              <option value="">—</option>
              {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          ) : (
            <input type={f.type === 'number' ? 'text' : f.type === 'date' ? 'date' : 'text'} inputMode={f.type === 'number' ? 'decimal' : undefined}
              value={values[f.name]} disabled={sent} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} />
          )}
        </label>
      ))}
      {error ? <div className="tv-error" role="alert">{error}</div> : null}
      {sent ? <div className="tv-card-done">Sent</div> : <button type="submit" disabled={busy}>Continue</button>}
    </form>
  )
}

export interface ChartData {
  title?: string; type: 'bar' | 'line'
  x: { key: string; label?: string; format?: 'text' | 'date' }
  series: { key: string; label: string; format?: 'number' | 'money' }[]
  rows: Record<string, Cell>[]
}

/** A short number for an axis: ₹1.2K, 3.4M. */
export function compact(v: number, format: 'number' | 'money' | undefined, f: Formats | undefined): string {
  try {
    return new Intl.NumberFormat(f?.locale, { notation: 'compact', maximumFractionDigits: 1, ...(format === 'money' ? { style: 'currency', currency: f?.currency ?? 'USD' } : {}) }).format(v)
  } catch { return String(v) }
}

/** Round axis steps (1, 2, 5 × 10ⁿ) from the lowest value (or 0) to the highest. */
export function ticks(lo: number, hi: number, count = 4): number[] {
  if (lo === hi) hi = lo + 1
  const raw = (hi - lo) / count
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = ([1, 2, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag
  const out: number[] = []
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.round(v / step) * step)
  if (out[out.length - 1]! < hi) out.push(out[out.length - 1]! + step)
  return out
}

/** Short label for a date on the x axis: 27 Nov. */
export function shortDate(v: Cell, f: Formats | undefined): string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return String(v ?? '')
  try { return new Intl.DateTimeFormat(f?.locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${v}T00:00:00Z`)) } catch { return v }
}

function Chart(props: ViewProps<ChartData>) {
  const { part, formats } = props
  const d = part.data
  const [asTable, setAsTable] = useState(false)
  const W = 340, H = 190, L = 46, R = 8, T = 10, B = 26
  const values = d.rows.flatMap((r) => d.series.map((s) => r[s.key]).filter((v): v is number => typeof v === 'number'))
  const ys = ticks(Math.min(0, ...values), Math.max(0, ...values))
  const lo = ys[0]!, hi = ys[ys.length - 1]!
  const y = (v: number) => T + (H - T - B) * (1 - (v - lo) / (hi - lo || 1))
  const n = d.rows.length
  const band = (W - L - R) / n
  const cx = (i: number) => L + band * (i + 0.5)
  const every = Math.max(1, Math.ceil(n / 7))   // at most about 7 labels under the chart
  const xLabel = (r: Record<string, Cell>) => (d.x.format === 'date' ? shortDate(r[d.x.key] ?? null, formats) : String(r[d.x.key] ?? ''))
  const fmt = (v: Cell, s: ChartData['series'][number]) => formatValue(v, s.format ?? 'number', formats)
  const summary = `${d.title ?? 'Chart'}: ${d.series.map((s) => s.label).join(', ')} by ${d.x.label ?? d.x.key}, ${n} ${n === 1 ? 'point' : 'points'}`
  const table: ViewPart = { ...part, data: { title: d.title, columns: [{ key: d.x.key, label: d.x.label ?? d.x.key, format: d.x.format }, ...d.series.map((s) => ({ key: s.key, label: s.label, format: s.format ?? 'number' }))], rows: d.rows } }
  return (
    <div className="tv-view tv-chart">
      <div className="tv-chart-head">
        {d.title ? <div className="tv-view-title">{d.title}</div> : <span />}
        <button type="button" className="tv-chart-switch" onClick={() => setAsTable(!asTable)}>{asTable ? 'Show as chart' : 'Show as table'}</button>
      </div>
      {asTable ? <Table {...props} part={table} /> : (
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary} className="tv-chart-svg">
          {ys.map((v) => (
            <g key={v}>
              <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className={v === 0 ? 'tv-chart-zero' : 'tv-chart-grid'} />
              <text x={L - 6} y={y(v)} dy="0.32em" textAnchor="end" className="tv-chart-tick">{compact(v, d.series[0]!.format, formats)}</text>
            </g>
          ))}
          {d.rows.map((r, i) => (i % every === 0 ? <text key={i} x={cx(i)} y={H - 8} textAnchor="middle" className="tv-chart-tick">{xLabel(r)}</text> : null))}
          {d.type === 'bar' ? d.rows.map((r, i) => {
            const w = (band * 0.72) / d.series.length
            return d.series.map((s, k) => {
              const v = r[s.key]
              if (typeof v !== 'number' || v === 0) return null   // nothing to draw (the hover text would be on a hairline)
              const x0 = cx(i) - (band * 0.72) / 2 + k * w
              return (
                <rect key={`${i}-${s.key}`} x={x0} width={Math.max(1, w - 1)} y={Math.min(y(v), y(0))} height={Math.max(1, Math.abs(y(v) - y(0)))} rx={2} className={`tv-chart-s${k + 1}`}>
                  <title>{`${xLabel(r)} · ${s.label}: ${fmt(v, s)}`}</title>
                </rect>
              )
            })
          }) : d.series.map((s, k) => {
            const pts = d.rows.map((r, i) => (typeof r[s.key] === 'number' ? [cx(i), y(r[s.key] as number), i] as const : null)).filter((p) => p !== null)
            return (
              <g key={s.key} className={`tv-chart-s${k + 1}`}>
                <polyline fill="none" points={pts.map(([px, py]) => `${px},${py}`).join(' ')} className="tv-chart-line" />
                {pts.map(([px, py, i]) => <circle key={i} cx={px} cy={py} r={n > 30 ? 1.5 : 2.5}><title>{`${xLabel(d.rows[i]!)} · ${s.label}: ${fmt(d.rows[i]![s.key] ?? null, s)}`}</title></circle>)}
              </g>
            )
          })}
        </svg>
      )}
      {d.series.length > 1 && !asTable ? (
        <div className="tv-chart-legend">{d.series.map((s, k) => <span key={s.key}><i className={`tv-chart-s${k + 1}`} aria-hidden="true" />{s.label}</span>)}</div>
      ) : null}
    </div>
  )
}

/** The panel's own drawing of the built-in views. Pass `views` to AssistantPanel to replace or add to them. */
export const defaultViews: Record<string, ViewComponent> = { choices: Choices, table: Table, record: Record, form: Form, chart: Chart, tiles: Tiles, html: Html }

/** True when no user message came after this one. */
export const isCurrent = (messages: TeovoMessage[], id: string) => {
  const i = messages.findIndex((m) => m.id === id)
  return i >= 0 && !messages.slice(i + 1).some((m) => m.role === 'user')
}
