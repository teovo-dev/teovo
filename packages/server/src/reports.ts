// Reports: documents the assistant writes inside a reply (a weekly summary, an analysis), kept apart from the
// conversation, versioned, and opened beside it. Sections are text (Markdown), tiles, a chart or a table, each checked
// here; the model never writes HTML.
import { z } from 'zod'

export interface ReportsConfig {
  /** Reports one reply may make. Default 2. */
  perReply?: number
  /**
   * What a report costs in the app's spend unit (createAssistant `spend`): set aside with `reserve` before it is
   * saved. Refused: no report, and the model says why. Default: nothing extra.
   */
  cost?: number
}

export const reportsOptions = (r: boolean | ReportsConfig | undefined): ReportsConfig | null => (r ? (r === true ? {} : r) : null)

const cell = z.union([z.string(), z.number(), z.boolean(), z.null()])
const tile = z.object({
  label: z.string().max(40), value: z.union([z.number(), z.string().max(40)]),
  format: z.enum(['number', 'money', 'percent', 'text']).optional(), change: z.number().optional(), note: z.string().max(60).optional(),
})
const chart = z.object({
  type: z.enum(['bar', 'line']),
  x: z.object({ key: z.string(), label: z.string().max(40).optional(), format: z.enum(['text', 'date']).optional() }),
  series: z.array(z.object({ key: z.string(), label: z.string().max(40), format: z.enum(['number', 'money']).optional() })).min(1).max(3),
  rows: z.array(z.record(z.string(), cell)).min(1).max(60),
})
const table = z.object({
  columns: z.array(z.object({ key: z.string(), label: z.string().max(40), format: z.enum(['text', 'number', 'money', 'date']).optional() })).min(1).max(10),
  rows: z.array(z.record(z.string(), cell)).max(200),
})

/** One section as the model writes it: a kind, and the fields of that kind (a flat shape models fill in reliably). */
export const sectionInput = z.object({
  kind: z.enum(['text', 'tiles', 'chart', 'table']),
  title: z.string().optional().describe('A heading for the section'),
  markdown: z.string().optional().describe('For kind "text": the words, in Markdown (headings, lists, bold); no HTML or images'),
  tiles: z.array(tile).optional().describe('For kind "tiles": 1 to 4 key numbers; money as plain numbers with format "money"; change = percent change'),
  chart: chart.optional().describe('For kind "chart": like the chart view'),
  table: table.optional().describe('For kind "table": columns and rows; money as plain numbers with format "money"'),
})

/** A section as kept: only the fields of its kind. */
export type ReportSection =
  | { kind: 'text'; title?: string; markdown: string }
  | { kind: 'tiles'; title?: string; tiles: z.infer<typeof tile>[] }
  | { kind: 'chart'; title?: string; chart: z.infer<typeof chart> }
  | { kind: 'table'; title?: string; table: z.infer<typeof table> }

const MAX_SECTIONS = 20
const MAX_TEXT = 8000
const MAX_TOTAL = 60_000

/** The sections checked and kept to their kind's fields, or a sentence for the model saying what to fix. */
export function checkSections(input: unknown): { sections: ReportSection[] } | { problem: string } {
  const parsed = z.array(sectionInput).min(1).max(MAX_SECTIONS).safeParse(input)
  if (!parsed.success) return { problem: `Give 1 to ${MAX_SECTIONS} sections, each with a kind and its fields.` }
  const out: ReportSection[] = []
  for (const [i, s] of parsed.data.entries()) {
    const title = s.title?.replace(/\s+/g, ' ').trim().slice(0, 120) || undefined
    const head = title ? { title } : {}
    const n = `Section ${i + 1} (${s.kind})`
    if (s.kind === 'text') {
      if (!s.markdown?.trim()) return { problem: `${n} needs markdown.` }
      if (s.markdown.length > MAX_TEXT) return { problem: `${n} is too long: keep each text section under ${MAX_TEXT} characters.` }
      out.push({ kind: 'text', ...head, markdown: s.markdown.trim() })
    } else if (s.kind === 'tiles') {
      if (!s.tiles?.length || s.tiles.length > 4) return { problem: `${n} needs 1 to 4 tiles.` }
      out.push({ kind: 'tiles', ...head, tiles: s.tiles })
    } else if (s.kind === 'chart') {
      if (!s.chart) return { problem: `${n} needs chart.` }
      const bad = s.chart.rows.some((r) => s.chart!.series.some((x) => r[x.key] !== null && r[x.key] !== undefined && typeof r[x.key] !== 'number'))
      if (bad) return { problem: `${n}: every series value must be a plain number.` }
      out.push({ kind: 'chart', ...head, chart: s.chart })
    } else {
      if (!s.table) return { problem: `${n} needs table.` }
      out.push({ kind: 'table', ...head, table: s.table })
    }
  }
  if (JSON.stringify(out).length > MAX_TOTAL) return { problem: 'The report is too long. Shorten it, or split it into two.' }
  return { sections: out }
}

/** The short id the model sees for a report. */
export const reportRef = (id: string) => `r:${id.slice(0, 8)}`

/** A report's table section as CSV (Excel-safe: a leading =, +, - or @ is quoted with a ' so it isn't run as a formula). */
export function tableCsv(t: z.infer<typeof table>): string {
  const esc = (v: unknown) => {
    let s = v === null || v === undefined ? '' : String(v)
    if (/^[=+\-@]/.test(s) && typeof v !== 'number') s = `'${s}`
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return [t.columns.map((c) => esc(c.label)).join(','), ...t.rows.map((r) => t.columns.map((c) => esc(r[c.key])).join(','))].join('\r\n')
}

export const REPORTS_RULE = 'When the user asks for a report, summary document or analysis to keep, or the answer is long and structured, write it ' +
  'with make_report (sections of text, tiles, a chart or a table) and say in a sentence what is in it; do not repeat it in your reply. ' +
  'To change a report you made, call make_report with revises set to its id: that makes a new version and keeps the old one.'
