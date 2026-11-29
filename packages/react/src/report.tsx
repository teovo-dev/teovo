import { useCallback, useEffect, useState } from 'react'
import { Markdown } from './markdown.js'
import { useAssistant } from './provider.js'
import { defaultViews, type ViewProps } from './views.js'

/** A report as GET …/reports/:id sends it. */
export interface ReportData {
  id: string
  firstId: string
  version: number
  title: string
  sections: ReportSectionData[]
  createdAt?: string
}
export type ReportSectionData =
  | { kind: 'text'; title?: string; markdown: string }
  | { kind: 'tiles'; title?: string; tiles: unknown[] }
  | { kind: 'chart'; title?: string; chart: Record<string, unknown> }
  | { kind: 'table'; title?: string; table: { columns: { key: string; label: string; format?: string }[]; rows: Record<string, unknown>[] } }

export interface ReportViewProps {
  /** The report (any of its versions). */
  id: string
  /** Called when the person picks another version, with its id. Default: the view switches itself. */
  onVersion?: (id: string) => void
  className?: string
}

/** A report's words as Markdown, to copy: headings, text, tiles as a list, tables as Markdown tables. */
export function reportMarkdown(r: ReportData): string {
  const cell = (v: unknown) => (v === null || v === undefined ? '' : String(v).replace(/\|/g, '\\|').replace(/\n/g, ' '))
  const parts = [`# ${r.title}`]
  for (const s of r.sections) {
    if (s.title) parts.push(`## ${s.title}`)
    if (s.kind === 'text') parts.push(s.markdown)
    if (s.kind === 'tiles') parts.push((s.tiles as { label: string; value: unknown; change?: number }[]).map((t) => `- ${t.label}: ${t.value}${t.change !== undefined ? ` (${t.change > 0 ? '+' : ''}${t.change}%)` : ''}`).join('\n'))
    if (s.kind === 'table') parts.push([`| ${s.table.columns.map((c) => cell(c.label)).join(' | ')} |`, `| ${s.table.columns.map(() => '---').join(' | ')} |`, ...s.table.rows.map((row) => `| ${s.table.columns.map((c) => cell(row[c.key])).join(' | ')} |`)].join('\n'))
  }
  return parts.join('\n\n')
}

/**
 * One report: its sections, Copy (as Markdown), a CSV of each table, and its versions. The panel shows it when a
 * report card is opened; an app can show it on a page of its own with `<ReportView id={id} />`.
 */
export function ReportView(props: ReportViewProps) {
  const { request, policy } = useAssistant()
  const [id, setId] = useState(props.id)
  useEffect(() => { setId(props.id) }, [props.id])
  const [data, setData] = useState<{ report: ReportData; versions: { id: string; version: number }[]; formats?: ViewProps['formats'] }>()
  const [error, setError] = useState<string>()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    let live = true
    setError(undefined)
    request(`/reports/${encodeURIComponent(id)}`).then(async (res) => {
      const body = (await res.json().catch(() => ({}))) as { report?: ReportData; versions?: { id: string; version: number }[]; formats?: ViewProps['formats']; error?: string }
      if (!live) return
      if (!res.ok || !body.report) { setError(body.error ?? 'The report could not be opened.'); return }
      setData({ report: body.report, versions: body.versions ?? [], ...(body.formats ? { formats: body.formats } : {}) })
    }).catch(() => { if (live) setError('The report could not be opened.') })
    return () => { live = false }
  }, [id, request])
  const pick = (v: string) => (props.onVersion ? props.onVersion(v) : setId(v))
  const download = useCallback(async (n: number) => {
    const res = await request(`/reports/${encodeURIComponent(id)}/csv?section=${n}`)
    if (!res.ok) { setError('That table could not be downloaded.'); return }
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'table.csv'
    const href = URL.createObjectURL(await res.blob())
    const a = document.createElement('a')
    a.href = href
    a.download = name
    a.click()
    setTimeout(() => URL.revokeObjectURL(href), 1000)
  }, [id, request])

  if (error) return <div className={`tv-report ${props.className ?? ''}`}><div className="tv-error" role="alert">{error}</div></div>
  if (!data) return <div className={`tv-report ${props.className ?? ''}`}><p className="tv-memory-empty">Opening the report…</p></div>
  const { report, versions } = data
  const at = versions.findIndex((v) => v.id === report.id)
  const formats = data.formats ?? ({ locale: policy.locale } as ViewProps['formats'])
  const view = (name: string, d: unknown) => {
    const Draw = defaultViews[name]!
    const p: ViewProps = { part: { view: name, data: d, id: `${report.id}-${name}` }, current: false, ask: () => {}, submit: async () => {}, formats }
    return <Draw {...p} />
  }
  return (
    <article className={`tv-report ${props.className ?? ''}`} aria-label={report.title}>
      <header className="tv-report-head">
        <h2 className="tv-report-title">{report.title}</h2>
        <div className="tv-report-tools">
          {versions.length > 1 ? (
            <span className="tv-versions" role="group" aria-label="Versions">
              <button type="button" className="tv-icon tv-icon-sm" aria-label="Earlier version" disabled={at <= 0} onClick={() => pick(versions[at - 1]!.id)}>‹</button>
              <span>v{report.version} of {versions.length}</span>
              <button type="button" className="tv-icon tv-icon-sm" aria-label="Later version" disabled={at >= versions.length - 1} onClick={() => pick(versions[at + 1]!.id)}>›</button>
            </span>
          ) : null}
          <button type="button" className="tv-btn" onClick={() => { void navigator.clipboard?.writeText(reportMarkdown(report)).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }) }}>
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </header>
      {report.sections.map((s, n) => (
        <section key={n} className="tv-report-section" aria-label={s.title ?? s.kind}>
          {s.title ? <h3 className="tv-report-section-title">{s.title}</h3> : null}
          {s.kind === 'text' ? <Markdown text={s.markdown} links={{ hosts: policy.linkHosts ?? [], outside: true }} /> : null}
          {s.kind === 'tiles' ? view('tiles', { tiles: s.tiles }) : null}
          {s.kind === 'chart' ? view('chart', s.chart) : null}
          {s.kind === 'table' ? (
            <>
              {view('table', s.table)}
              <button type="button" className="tv-btn tv-report-csv" aria-label={`Download ${s.title ?? 'table'} as CSV`} onClick={() => void download(n)}>Download CSV</button>
            </>
          ) : null}
        </section>
      ))}
    </article>
  )
}
