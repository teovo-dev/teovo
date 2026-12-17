// Taking a reply out of the chat: a table or chart as a CSV file, a view as a PDF (the browser's own Save as PDF),
// and the whole reply as a picture to share (WhatsApp). All of it is made in the browser from what the reply already
// shows: nothing new is asked of the server, and nothing is sent anywhere but where the person shares it.
import type { Formats, TeovoMessage, View } from './types.js'
import { compact, formatValue, shortDate, ticks, type Cell, type CellFormat, type ChartData, type TableData, type Tile } from './views.js'

/** The rows behind a table or chart view. */
export interface Sheet { title?: string; columns: { key: string; label: string; format?: CellFormat }[]; rows: Record<string, Cell>[] }

const isObject = (v: unknown): v is Record<string, any> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

/** The rows of a table or chart view; null for any other view, or data of another shape (an app's own view). */
export function viewSheet(view: Pick<View, 'view' | 'data'>): Sheet | null {
  const d = view.data as unknown
  if (!isObject(d) || !Array.isArray(d.rows) || !d.rows.every(isObject)) return null
  const title = typeof d.title === 'string' && d.title ? d.title : undefined
  if (view.view === 'table' && Array.isArray(d.columns) && d.columns.length && d.columns.every((c: unknown) => isObject(c) && typeof c.key === 'string')) {
    const t = d as TableData
    return { title, columns: t.columns.map((c) => ({ key: c.key, label: String(c.label ?? c.key), format: c.format })), rows: t.rows }
  }
  if (view.view === 'chart' && isObject(d.x) && typeof d.x.key === 'string' && Array.isArray(d.series) && d.series.every((s: unknown) => isObject(s) && typeof s.key === 'string')) {
    const c = d as ChartData
    return { title, columns: [{ key: c.x.key, label: c.x.label ?? c.x.key, format: c.x.format }, ...c.series.map((s) => ({ key: s.key, label: String(s.label ?? s.key), format: s.format ?? 'number' as const }))], rows: c.rows }
  }
  return null
}

/**
 * A sheet as CSV, with the values as the tools gave them (1250, 2026-11-27), so a spreadsheet can add them up.
 * Text that starts with =, +, - or @ (or a tab or line break) gets a ' in front, so a spreadsheet shows it and never
 * runs it as a formula: cells can hold customers' own words.
 */
export function sheetCsv(s: Sheet): string {
  const esc = (v: unknown) => {
    let t = v === null || v === undefined ? '' : String(v)
    if (typeof v !== 'number' && /^[=+\-@\t\r\n]/.test(t)) t = `'${t}`
    return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t
  }
  return [s.columns.map((c) => esc(c.label)).join(','), ...s.rows.map((r) => s.columns.map((c) => esc(r[c.key])).join(','))].join('\r\n')
}

/**
 * A sheet as tab-separated text, for the clipboard: a spreadsheet pastes it into cells. Tabs and line breaks inside a
 * cell become spaces, and text starting with =, +, - or @ gets a ' in front, as in the CSV.
 */
export function sheetTsv(s: Sheet): string {
  const esc = (v: unknown) => {
    const t = v === null || v === undefined ? '' : String(v).replace(/[\t\r\n]+/g, ' ')
    return typeof v !== 'number' && /^[=+\-@]/.test(t) ? `'${t}` : t
  }
  return [s.columns.map((c) => esc(c.label)).join('\t'), ...s.rows.map((r) => s.columns.map((c) => esc(r[c.key])).join('\t'))].join('\n')
}

/** A file name from a title: letters, digits, spaces, dots and dashes of any language, 60 at most. */
export function fileName(title: string | undefined, ext: string, fallback = 'table'): string {
  const base = (title ?? '').replace(/[^\p{L}\p{M}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 60).replace(/^\.+/, '')
  return `${base || fallback}.${ext}`
}

/** One piece of a reply, ready to draw: the same pieces make the picture and the printed page. */
export type Block =
  | { type: 'text'; text: string; style: 'h' | 'p' | 'li' }
  | { type: 'gap' }
  | { type: 'table'; title?: string; head: string[]; right: boolean[]; rows: string[][]; more: number }
  | { type: 'pairs'; title: string; pairs: [string, string][] }
  | { type: 'tiles'; title?: string; tiles: { label: string; value: string; change?: string; dir?: 'up' | 'down' | 'flat' }[] }
  | { type: 'chart'; title?: string; data: ChartData }

/** The most rows of one table in a picture; the rest become "+ 12 more rows". A printed page takes them all. */
export const PICTURE_ROWS = 30

function tableBlock(s: Sheet, formats: Formats | undefined, maxRows: number): Block {
  const shown = s.rows.slice(0, maxRows)
  return {
    type: 'table', title: s.title, head: s.columns.map((c) => c.label),
    right: s.columns.map((c) => c.format === 'number' || c.format === 'money'),
    rows: shown.map((r) => s.columns.map((c) => formatValue(r[c.key], c.format, formats))),
    more: s.rows.length - shown.length,
  }
}

/**
 * A built-in view as blocks: a table, a chart (on a page: followed by its numbers), a record, tiles. Nothing for
 * views that ask something (choices, a form) or an app's own.
 */
export function viewBlocks(view: Pick<View, 'view' | 'data'>, formats: Formats | undefined, page = false): Block[] {
  const d = view.data as unknown
  if (!isObject(d)) return []
  const sheet = viewSheet(view)
  if (view.view === 'table' && sheet) return [tableBlock(sheet, formats, page ? Infinity : PICTURE_ROWS)]
  if (view.view === 'chart' && sheet && sheet.rows.length && (d.type === 'bar' || d.type === 'line')) {
    const chart: Block = { type: 'chart', title: sheet.title, data: d as ChartData }
    return page ? [chart, tableBlock({ ...sheet, title: undefined }, formats, Infinity)] : [chart]
  }
  if (view.view === 'record' && Array.isArray(d.fields)) {
    const fields = (d.fields as unknown[]).filter(isObject)
    return [{ type: 'pairs', title: String(d.title ?? ''), pairs: fields.map((f) => [String(f.label ?? ''), formatValue(f.value as Cell, f.format as CellFormat, formats)]) }]
  }
  // A drawing is not run outside its frame: its title and summary stand in for it.
  if (view.view === 'html' && typeof d.summary === 'string') {
    return [...(typeof d.title === 'string' && d.title ? [{ type: 'text' as const, text: d.title, style: 'h' as const }] : []), { type: 'text', text: `${d.summary} (drawing in the chat)`, style: 'p' }]
  }
  if (view.view === 'tiles' && Array.isArray(d.tiles)) {
    const pct = (n: number) => new Intl.NumberFormat(formats?.locale, { maximumFractionDigits: 1 }).format(n)
    const tiles = (d.tiles as unknown[]).filter(isObject).map((x) => {
      const t = x as Tile
      const value = t.format === 'percent' && typeof t.value === 'number' ? `${pct(t.value)}%`
        : formatValue(t.value, t.format === 'money' || t.format === 'number' ? t.format : 'text', formats)
      const change = typeof t.change === 'number' ? `${t.change > 0 ? '▲' : t.change < 0 ? '▼' : '='} ${pct(Math.abs(t.change))}%${t.note ? ` ${t.note}` : ''}` : t.note
      return { label: String(t.label ?? ''), value, ...(change ? { change } : {}), ...(typeof t.change === 'number' ? { dir: t.change > 0 ? 'up' as const : t.change < 0 ? 'down' as const : 'flat' as const } : {}) }
    })
    return tiles.length ? [{ type: 'tiles', title: typeof d.title === 'string' ? d.title : undefined, tiles }] : []
  }
  return []
}

/** One line of Markdown as plain words: links by their text, no pictures, no emphasis marks. */
function plain(s: string): string {
  return s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/(^|[\s(])\*(\S(?:[^*]*\S)?)\*(?=$|[\s).,;:!?])/g, '$1$2')
    .replace(/[ \t]+/g, ' ').trim()
}

const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => plain(c.replace(/\\\|/g, '|')))
const RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/
const NUMERIC = /^[\s₹$€£¥+\-(]*\d[\d,.\s]*%?\)?$/

/** A reply's Markdown as blocks: headings, paragraphs, list items, and its tables as tables. */
export function textBlocks(markdown: string, maxRows = PICTURE_ROWS): Block[] {
  const out: Block[] = []
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  let code = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (/^\s*```/.test(line)) { code = !code; continue }
    if (code) { if (line.trim()) out.push({ type: 'text', text: line.replace(/\t/g, '  ').trimEnd(), style: 'p' }); continue }
    if (!line.trim()) { if (out.length && out[out.length - 1]!.type !== 'gap') out.push({ type: 'gap' }); continue }
    if (line.includes('|') && RULE.test(lines[i + 1] ?? '') && (lines[i + 1] ?? '').includes('-')) {
      const head = cells(line)
      const body: string[][] = []
      i += 2
      for (; i < lines.length && lines[i]!.includes('|') && lines[i]!.trim(); i++) {
        const row = cells(lines[i]!)
        body.push(head.map((_, k) => row[k] ?? ''))
      }
      i--
      const shown = body.slice(0, maxRows)
      out.push({ type: 'table', head, right: head.map((_, k) => body.length > 0 && body.every((r) => !r[k] || NUMERIC.test(r[k]!)) && body.some((r) => r[k])), rows: shown, more: body.length - shown.length })
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) continue   // a rule between sections
    const h = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line)
    if (h) { const text = plain(h[1]!); if (text) out.push({ type: 'text', text, style: 'h' }); continue }
    const li = /^\s*[-*+]\s+(.*)$/.exec(line)
    if (li) { const text = plain(li[1]!); if (text) out.push({ type: 'text', text, style: 'li' }); continue }
    const text = plain(line.replace(/^\s*>\s?/, ''))
    if (text) out.push({ type: 'text', text, style: 'p' })
  }
  while (out.length && out[out.length - 1]!.type === 'gap') out.pop()
  return out
}

/** A whole reply as blocks, in the order shown: its words and its tables, charts, records and tiles. */
export function replyBlocks(message: Pick<TeovoMessage, 'parts' | 'metadata'>, page = false): Block[] {
  const out: Block[] = []
  for (const p of message.parts) {
    const next = p.type === 'text' ? textBlocks(p.text, page ? Infinity : PICTURE_ROWS)
      : p.type === 'data-view' ? viewBlocks(p.data as View, message.metadata?.formats, page) : []
    if (!next.length) continue
    if (out.length) out.push({ type: 'gap' })
    out.push(...next)
  }
  return out
}

// ---------- Drawing ----------

/** The picture's width in CSS pixels; it is drawn at twice that, so it stays sharp on a phone. */
export const PICTURE_WIDTH = 720
/** A picture is never taller than this (phones refuse larger canvases); what doesn't fit is left off. */
export const PICTURE_MAX_HEIGHT = 5600
const PAD = 28
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Helvetica Neue", Arial, sans-serif'
const INK = '#111827', MUTED = '#6b7280', LINE = '#e5e7eb', STRONG = '#d1d5db', UP = '#15803d', DOWN = '#b91c1c'
const SERIES = ['#2563eb', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#14b8a6']
const font = (px: number, bold = false) => `${bold ? '600 ' : ''}${px}px ${FONT}`

export interface PaintOptions {
  /** Width to draw in, in CSS pixels. */
  width?: number
  /** A line above the blocks: the assistant's name on the left, the date on the right. */
  name?: string
  date?: string
  /** The tenant's formats, for a chart's axis (compact money, short dates). */
  formats?: Formats
  /** Measure only: nothing is drawn, the height is returned. */
  dry?: boolean
}

type Ctx = CanvasRenderingContext2D

/** Draws blocks top to bottom on a canvas and returns the height used. With `dry`, only measures. */
export function paintBlocks(ctx: Ctx, blocks: Block[], opts: PaintOptions = {}): number {
  const W = opts.width ?? PICTURE_WIDTH
  const dry = opts.dry === true
  const avail = W - PAD * 2
  const measure = (s: string, f: string) => { ctx.font = f; return ctx.measureText(s).width }
  const text = (s: string, x: number, y: number, f: string, color = INK, align: CanvasTextAlign = 'left') => {
    if (dry || !s) return
    ctx.font = f; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = 'middle'
    ctx.fillText(s, x, y)
  }
  const rect = (x: number, y: number, w: number, h: number, color: string) => { if (!dry) { ctx.fillStyle = color; ctx.fillRect(x, y, w, h) } }
  /** Cut to fit, ending in … */
  const fit = (s: string, f: string, max: number) => {
    if (measure(s, f) <= max) return s
    const chars = Array.from(s)
    let lo = 0, hi = chars.length
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (measure(`${chars.slice(0, mid).join('')}…`, f) <= max) lo = mid; else hi = mid - 1 }
    return `${chars.slice(0, lo).join('').trimEnd()}…`
  }
  /** Break into lines at spaces; a word wider than the line (a long id, text without spaces) breaks where it must. */
  const wrap = (s: string, f: string, max: number) => {
    const lines: string[] = []
    let line = ''
    for (const word of s.split(' ')) {
      const tried = line ? `${line} ${word}` : word
      if (measure(tried, f) <= max) { line = tried; continue }
      if (line) lines.push(line)
      line = ''
      let rest = Array.from(word)
      while (rest.length && measure(rest.join(''), f) > max) {
        let n = 1
        while (n < rest.length && measure(rest.slice(0, n + 1).join(''), f) <= max) n++
        lines.push(rest.slice(0, n).join(''))
        rest = rest.slice(n)
      }
      line = rest.join('')
    }
    if (line) lines.push(line)
    return lines
  }
  const title = (s: string | undefined, y: number) => {
    if (!s) return y
    text(fit(s, font(15, true), avail), PAD, y + 11, font(15, true))
    return y + 28
  }

  let y = PAD
  if (opts.name || opts.date) {
    text(fit(opts.name ?? '', font(15, true), avail * 0.6), PAD, y + 10, font(15, true))
    text(opts.date ?? '', W - PAD, y + 10, font(13), MUTED, 'right')
    y += 28
    rect(PAD, y, avail, 1, LINE)
    y += 16
  }
  for (const b of blocks) {
    if (y > PICTURE_MAX_HEIGHT) break
    if (b.type === 'gap') { y += 10; continue }
    if (b.type === 'text') {
      const f = b.style === 'h' ? font(17, true) : font(16)
      const indent = b.style === 'li' ? 18 : 0
      if (b.style === 'h') y += 4
      if (b.style === 'li') text('•', PAD + 4, y + 12, f, MUTED)
      for (const line of wrap(b.text, f, avail - indent)) { text(line, PAD + indent, y + 12, f); y += 24 }
      y += b.style === 'h' ? 4 : 2
      continue
    }
    if (b.type === 'table') {
      y = title(b.title, y)
      const hf = font(12, true), cf = font(14)
      const natural = b.head.map((h, k) => Math.max(measure(h, hf), ...b.rows.map((r) => measure(r[k] ?? '', cf))) + 20)
      // Too wide: only the widest columns give way (a long name is cut, the amounts next to it stay whole).
      let cap = Infinity
      if (natural.reduce((a, n) => a + n, 0) > avail) {
        let lo = 0, hi = avail
        for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (natural.reduce((a, n) => a + Math.min(n, mid), 0) > avail) hi = mid; else lo = mid }
        cap = lo
      }
      const capped = natural.map((n) => Math.min(n, cap))
      const total = capped.reduce((a, n) => a + n, 0) || 1
      const widths = capped.map((n) => (n * avail) / total)
      const row = (cellsOf: string[], f: string, color: string, top: number, h: number) => {
        let x = PAD
        cellsOf.forEach((c, k) => {
          const w = widths[k]!
          const s = fit(c, f, Math.max(8, w - 16))
          if (b.right[k]) text(s, x + w - 8, top + h / 2, f, color, 'right'); else text(s, x + 8, top + h / 2, f, color)
          x += w
        })
      }
      row(b.head, hf, MUTED, y, 28)
      y += 28
      rect(PAD, y, avail, 1, STRONG)
      for (const r of b.rows) {
        if (y > PICTURE_MAX_HEIGHT) break
        row(r, cf, INK, y, 30)
        y += 30
        rect(PAD, y, avail, 1, LINE)
      }
      if (b.more > 0) { text(`+ ${b.more} more ${b.more === 1 ? 'row' : 'rows'}`, PAD + 8, y + 14, font(13), MUTED); y += 26 }
      y += 8
      continue
    }
    if (b.type === 'pairs') {
      y = title(b.title, y)
      for (const [label, value] of b.pairs) {
        text(fit(label, font(14), avail * 0.42), PAD + 8, y + 15, font(14), MUTED)
        text(fit(value, font(14, true), avail * 0.54), W - PAD - 8, y + 15, font(14, true), INK, 'right')
        y += 30
        rect(PAD, y, avail, 1, LINE)
      }
      y += 8
      continue
    }
    if (b.type === 'tiles') {
      y = title(b.title, y)
      const cols = Math.min(3, b.tiles.length), gap = 10
      const tw = (avail - gap * (cols - 1)) / cols
      const th = b.tiles.some((t) => t.change) ? 84 : 66
      b.tiles.forEach((t, i) => {
        const x = PAD + (i % cols) * (tw + gap), top = y + Math.floor(i / cols) * (th + gap)
        rect(x, top, tw, th, LINE)
        rect(x + 1, top + 1, tw - 2, th - 2, '#ffffff')
        text(fit(t.label, font(12), tw - 24), x + 12, top + 18, font(12), MUTED)
        text(fit(t.value, font(20, true), tw - 24), x + 12, top + 43, font(20, true))
        if (t.change) text(fit(t.change, font(12), tw - 24), x + 12, top + 68, font(12), t.dir === 'up' ? UP : t.dir === 'down' ? DOWN : MUTED)
      })
      y += Math.ceil(b.tiles.length / cols) * (th + gap) - gap + 8
      continue
    }
    if (b.type === 'chart') {
      y = title(b.title, y)
      y = chart(b.data, y) + 8
    }
  }
  return Math.min(PICTURE_MAX_HEIGHT, y + PAD - 8)

  /** The same chart the panel draws (its axis steps, short dates and compact numbers), on a canvas. */
  function chart(d: ChartData, top: number): number {
    const H = 250, L = 58, R = 8, T = 10, B = 28
    const tf = font(11)
    const values = d.rows.flatMap((r) => d.series.map((s) => r[s.key]).filter((v): v is number => typeof v === 'number'))
    const ys = ticks(Math.min(0, ...values), Math.max(0, ...values))
    const lo = ys[0]!, hi = ys[ys.length - 1]!
    const py = (v: number) => top + T + (H - T - B) * (1 - (v - lo) / (hi - lo || 1))
    const n = d.rows.length
    const band = (avail - L - R) / n
    const cx = (i: number) => PAD + L + band * (i + 0.5)
    const every = Math.max(1, Math.ceil(n / 8))
    const xLabel = (r: Record<string, Cell>) => (d.x.format === 'date' ? shortDate(r[d.x.key] ?? null, opts.formats) : String(r[d.x.key] ?? ''))
    for (const v of ys) {
      rect(PAD + L, py(v), avail - L - R, 1, v === 0 ? STRONG : LINE)
      text(compact(v, d.series[0]?.format, opts.formats), PAD + L - 6, py(v), tf, MUTED, 'right')
    }
    d.rows.forEach((r, i) => { if (i % every === 0) text(fit(xLabel(r), tf, band * every - 4), cx(i), top + H - 10, tf, MUTED, 'center') })
    if (!dry) {
      d.series.forEach((s, k) => {
        const color = SERIES[k % SERIES.length]!
        if (d.type === 'bar') {
          const w = (band * 0.72) / d.series.length
          d.rows.forEach((r, i) => {
            const v = r[s.key]
            if (typeof v !== 'number' || v === 0) return
            rect(cx(i) - (band * 0.72) / 2 + k * w, Math.min(py(v), py(0)), Math.max(1, w - 1), Math.max(1, Math.abs(py(v) - py(0))), color)
          })
          return
        }
        const pts = d.rows.map((r, i) => (typeof r[s.key] === 'number' ? [cx(i), py(r[s.key] as number)] as const : null)).filter((p) => p !== null)
        ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 2; ctx.lineJoin = 'round'
        ctx.beginPath()
        pts.forEach(([x, yy], i) => { if (i === 0) ctx.moveTo(x, yy); else ctx.lineTo(x, yy) })
        ctx.stroke()
        for (const [x, yy] of pts) { ctx.beginPath(); ctx.arc(x, yy, n > 30 ? 1.5 : 3, 0, Math.PI * 2); ctx.fill() }
      })
    }
    let bottom = top + H
    if (d.series.length > 1) {
      let x = PAD + L
      d.series.forEach((s, k) => {
        const w = measure(s.label, font(12))
        if (x + 16 + w > W - PAD) { x = PAD + L; bottom += 20 }
        rect(x, bottom + 5, 10, 10, SERIES[k % SERIES.length]!)
        text(s.label, x + 16, bottom + 10, font(12), MUTED)
        x += 16 + w + 16
      })
      bottom += 22
    }
    return bottom
  }
}

/** Blocks drawn on a new canvas of `doc`, white behind them, at twice the size; null where there is no canvas. */
export function blocksCanvas(doc: Document, blocks: Block[], opts: PaintOptions = {}): HTMLCanvasElement | null {
  const canvas = doc.createElement('canvas')
  const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null
  if (!ctx) return null
  const W = opts.width ?? PICTURE_WIDTH
  const h = paintBlocks(ctx, blocks, { ...opts, dry: true })
  const scale = 2
  canvas.width = W * scale
  canvas.height = Math.ceil(h * scale)
  ctx.scale(scale, scale)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, W, h)
  paintBlocks(ctx, blocks, { ...opts, dry: false })
  return canvas
}

/** A reply's blocks as a PNG picture. Throws where the browser can't draw one. */
export async function blocksPicture(blocks: Block[], opts: PaintOptions = {}): Promise<Blob> {
  const canvas = blocksCanvas(document, blocks, opts)
  if (!canvas) throw new Error('This browser can’t make a picture.')
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture could not be made.'))), 'image/png'))
}

/** What a picture of a reply leaves out: the controls under and around it, not what it says. */
export const PICTURE_SKIP = '.tv-msg-actions, .tv-time, .tv-view-export, .tv-steps, .tv-chips, [data-teovo-picture="skip"]'

const XHTML = 'http://www.w3.org/1999/xhtml'

/** A file the page can read (a blob, a data URL, its own site, or a server that allows it) as a data URL; null if not. */
async function dataUrl(url: string): Promise<string | null> {
  if (url.startsWith('data:')) return url
  try {
    const r = await fetch(url)
    if (!r.ok) return null
    const b = await r.blob()
    return await new Promise((resolve) => { const f = new FileReader(); f.onload = () => resolve(String(f.result)); f.onerror = () => resolve(null); f.readAsDataURL(b) })
  } catch { return null }
}

/** The page's own @font-face rules for the families the reply uses, with each font read in, so the picture has them. */
async function fontFaces(families: Set<string>): Promise<string> {
  const out: string[] = []
  let size = 0
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList
    try { rules = sheet.cssRules } catch { continue }   // another site's stylesheet: not readable
    for (const rule of Array.from(rules)) {
      if (!(rule instanceof CSSFontFaceRule)) continue
      const family = rule.style.getPropertyValue('font-family').replace(/["']/g, '').trim().toLowerCase()
      if (!families.has(family)) continue
      let css = rule.cssText
      const base = sheet.href ?? location.href
      for (const m of Array.from(css.matchAll(/url\((["']?)([^"')]+)\1\)/g))) {
        const data = await dataUrl(new URL(m[2] ?? '', base).href)
        if (!data) { css = ''; break }
        size += data.length
        css = css.replace(m[0], `url("${data}")`)
      }
      if (css) out.push(css)
      if (size > 4_000_000) return out.join('\n')   // enough: the rest falls back to the system's fonts
    }
  }
  return out.join('\n')
}

/** Copies every computed style of `from` onto `to`, so the copy looks the same away from the page's stylesheets. */
function copyStyle(from: Element, to: HTMLElement | SVGElement) {
  const cs = getComputedStyle(from)
  let css = ''
  // Heights follow the content, since the controls left out took room; pictures and charts keep theirs.
  const sized = from instanceof SVGSVGElement || from instanceof HTMLImageElement || from instanceof HTMLCanvasElement
  for (let i = 0; i < cs.length; i++) {
    const k = cs.item(i)
    if (!sized && (k === 'height' || k === 'block-size')) continue
    css += `${k}:${cs.getPropertyValue(k)};`
  }
  to.setAttribute('style', css)
}

/**
 * A reply as a PNG that looks exactly as the chat shows it: a copy of its elements with their styles, fonts and
 * pictures written in, drawn as an SVG image. An SVG image runs no script and loads nothing, so the copy can only be
 * what the reply already shows. Throws where it can't be made (a drawing in a frame, a browser that refuses): the
 * caller then draws the reply's blocks instead.
 */
export async function elementPicture(el: HTMLElement, opts: { name?: string; date?: string } = {}): Promise<Blob> {
  if (el.querySelector('iframe')) throw new Error('A drawing in a frame can’t be copied into a picture.')
  const clone = el.cloneNode(true) as HTMLElement
  const from = [el, ...Array.from(el.querySelectorAll('*'))]
  const to = [clone, ...Array.from(clone.querySelectorAll('*'))] as (HTMLElement | SVGElement)[]
  const families = new Set<string>()
  const skip: Element[] = []
  for (let i = 0; i < from.length; i++) {
    const f = from[i]!, t = to[i]!
    if (f.matches(PICTURE_SKIP)) { skip.push(t); continue }
    copyStyle(f, t)
    for (const family of getComputedStyle(f).fontFamily.split(',')) families.add(family.replace(/["']/g, '').trim().toLowerCase())
    if (f instanceof HTMLImageElement) {
      const data = await dataUrl(f.currentSrc || f.src)
      if (data) t.setAttribute('src', data); else skip.push(t)
      t.removeAttribute('srcset')
    }
    if (f instanceof HTMLCanvasElement) {
      const img = document.createElement('img')
      try { img.src = f.toDataURL() } catch { skip.push(t); continue }
      img.setAttribute('style', t.getAttribute('style') ?? '')
      t.replaceWith(img)
    }
  }
  for (const s of skip) s.remove()
  // Laid out on its own: full width, no hover look, no animation.
  const width = Math.ceil(el.getBoundingClientRect().width)
  clone.style.maxWidth = 'none'
  clone.style.width = `${width}px`
  clone.style.margin = '0'
  const root = getComputedStyle(el)
  const bg = (() => { for (let n: Element | null = el; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; if (c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c)) return c } return '#ffffff' })()
  const PADX = 20
  const wrap = document.createElement('div')
  wrap.setAttribute('xmlns', XHTML)
  wrap.setAttribute('style', `box-sizing:border-box;width:${width + PADX * 2}px;padding:16px ${PADX}px 20px;background:${bg};color:${root.color};font-family:${root.fontFamily};font-size:${root.fontSize};line-height:${root.lineHeight}`)
  if (opts.name || opts.date) {
    const head = document.createElement('div')
    head.setAttribute('style', `display:flex;justify-content:space-between;gap:12px;margin-bottom:12px;font-size:12px;font-weight:600;color:${getComputedStyle(el).getPropertyValue('--tv-muted') || '#6b7280'}`)
    for (const t of [opts.name ?? '', opts.date ?? '']) { const s = document.createElement('span'); s.textContent = t; head.appendChild(s) }
    wrap.appendChild(head)
  }
  wrap.appendChild(clone)
  // Measured where it can be laid out, out of sight.
  const measure = document.createElement('div')
  measure.setAttribute('style', 'position:fixed;left:-100000px;top:0;pointer-events:none')
  measure.appendChild(wrap)
  document.body.appendChild(measure)
  const height = Math.min(Math.ceil(wrap.getBoundingClientRect().height), PICTURE_MAX_HEIGHT)
  measure.remove()
  const W = width + PADX * 2
  const fonts = await fontFaces(families)
  const xml = new XMLSerializer().serializeToString(wrap)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}"><style>${fonts.replace(/</g, '')}</style><foreignObject x="0" y="0" width="100%" height="100%">${xml}</foreignObject></svg>`
  const img = new Image()
  img.decoding = 'sync'
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve()
    img.onerror = () => reject(new Error('The picture could not be made.'))
    setTimeout(() => reject(new Error('The picture could not be made.')), 8000)   // a browser that never draws it
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  })
  const scale = Math.min(3, Math.max(2, window.devicePixelRatio || 1))
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(W * scale)
  canvas.height = Math.ceil(height * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('This browser can’t make a picture.')
  ctx.scale(scale, scale)
  ctx.drawImage(img, 0, 0, W, height)
  return new Promise((resolve, reject) => {
    try { canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture could not be made.'))), 'image/png') } catch (e) { reject(e) }
  })
}

// ---------- Saving, sharing, printing ----------

/** Save a file the browser already holds, under `name`. */
export function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** True on a phone or tablet whose browser can hand files to other apps (the share sheet, with WhatsApp in it). */
export function sharesFiles(): boolean {
  return typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0 && typeof navigator.canShare === 'function' && typeof navigator.share === 'function'
}

/**
 * Hand a file to the phone's share sheet; where there is none (a desktop), or it refuses, save it instead.
 * Says which happened; 'cancelled' when the person closed the sheet.
 */
export async function shareFile(blob: Blob, name: string): Promise<'shared' | 'saved' | 'cancelled'> {
  if (sharesFiles()) {
    try {
      const file = new File([blob], name, { type: blob.type })
      if (navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return 'shared' }
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') return 'cancelled'
    }
  }
  saveFile(blob, name)
  return 'saved'
}

const PRINT_CSS = `
@page { margin: 16mm 14mm; }
html { font: 11pt/1.45 ${FONT}; color: ${INK}; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; }
.from { display: flex; justify-content: space-between; gap: 12pt; color: ${MUTED}; font-size: 9pt; border-bottom: 1px solid ${LINE}; padding-bottom: 6pt; margin-bottom: 12pt; }
h2 { font-size: 13pt; margin: 14pt 0 6pt; break-after: avoid; }
p { margin: 0 0 6pt; }
p.li { padding-left: 14pt; text-indent: -10pt; }
table { border-collapse: collapse; width: 100%; font-size: 10pt; margin: 0 0 12pt; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
th, td { text-align: left; padding: 5pt 8pt; border-bottom: 1px solid ${LINE}; vertical-align: top; }
thead th { color: ${MUTED}; font-size: 8.5pt; text-transform: uppercase; letter-spacing: 0.03em; border-bottom-color: ${STRONG}; }
tbody th { color: ${MUTED}; font-weight: 400; width: 40%; }
.r { text-align: right; font-variant-numeric: tabular-nums; }
.tiles { display: flex; flex-wrap: wrap; gap: 8pt; margin: 0 0 12pt; }
.tile { border: 1px solid ${LINE}; border-radius: 6pt; padding: 8pt 10pt; min-width: 120pt; break-inside: avoid; }
.tile small { display: block; color: ${MUTED}; font-size: 8.5pt; }
.tile b { display: block; font-size: 15pt; }
.tile .up { color: ${UP}; } .tile .down { color: ${DOWN}; }
canvas { display: block; width: 100%; max-width: 180mm; height: auto; margin: 0 0 10pt; break-inside: avoid; }
`

/**
 * Write blocks into an empty document as a page to print. Built element by element with text nodes, so nothing in
 * a cell (a customer's note) is ever read as HTML. `title` becomes the document's title, which browsers offer as the
 * PDF's file name.
 */
export function fillPrintDoc(doc: Document, blocks: Block[], opts: { title: string; name?: string; date?: string; formats?: Formats }): void {
  doc.title = opts.title
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string) => {
    const e = doc.createElement(tag)
    if (text !== undefined) e.textContent = text
    if (cls) e.className = cls
    return e
  }
  try {
    const Sheet = (doc.defaultView as (Window & typeof globalThis) | null)?.CSSStyleSheet
    const sheet = new Sheet!()
    sheet.replaceSync(PRINT_CSS)
    doc.adoptedStyleSheets = [sheet]
  } catch {
    doc.head.appendChild(el('style', PRINT_CSS))
  }
  const body = doc.body
  body.textContent = ''
  if (opts.name || opts.date) {
    const from = el('div', undefined, 'from')
    from.append(el('span', opts.name ?? ''), el('span', opts.date ?? ''))
    body.appendChild(from)
  }
  for (const b of blocks) {
    if (b.type === 'gap') continue
    if (b.type === 'text') { body.appendChild(b.style === 'h' ? el('h2', b.text) : el('p', b.style === 'li' ? `• ${b.text}` : b.text, b.style === 'li' ? 'li' : undefined)); continue }
    if (b.title) body.appendChild(el('h2', b.title))
    if (b.type === 'table') {
      const table = el('table'), thead = el('thead'), tbody = el('tbody'), hr = el('tr')
      b.head.forEach((h, k) => { const th = el('th', h, b.right[k] ? 'r' : undefined); th.scope = 'col'; hr.appendChild(th) })
      thead.appendChild(hr)
      for (const r of b.rows) {
        const tr = el('tr')
        r.forEach((c, k) => tr.appendChild(el('td', c, b.right[k] ? 'r' : undefined)))
        tbody.appendChild(tr)
      }
      table.append(thead, tbody)
      body.appendChild(table)
      if (b.more > 0) body.appendChild(el('p', `+ ${b.more} more ${b.more === 1 ? 'row' : 'rows'}`))
    } else if (b.type === 'pairs') {
      const table = el('table'), tbody = el('tbody')
      for (const [label, value] of b.pairs) {
        const tr = el('tr'), th = el('th', label)
        th.scope = 'row'
        tr.append(th, el('td', value))
        tbody.appendChild(tr)
      }
      table.appendChild(tbody)
      body.appendChild(table)
    } else if (b.type === 'tiles') {
      const grid = el('div', undefined, 'tiles')
      for (const t of b.tiles) {
        const tile = el('div', undefined, 'tile')
        tile.append(el('small', t.label), el('b', t.value))
        if (t.change) tile.appendChild(el('small', t.change, t.dir === 'up' || t.dir === 'down' ? t.dir : undefined))
        grid.appendChild(tile)
      }
      body.appendChild(grid)
    } else {
      // The chart is drawn in this document's own canvas (no picture is loaded, so a strict content policy can't block it).
      const canvas = blocksCanvas(doc, [{ ...b, title: undefined }], { formats: opts.formats, width: PICTURE_WIDTH })
      if (canvas) { canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', b.title ?? 'Chart'); body.appendChild(canvas) }
    }
  }
}

let frame: HTMLIFrameElement | undefined

/**
 * Open the browser's print window on a page made of these blocks, where the person picks Save as PDF (or a printer).
 * The page lives in a hidden frame of its own, so the app's screen and styles are not part of it. False where the
 * browser can't print.
 */
export function printBlocks(blocks: Block[], opts: { title: string; name?: string; date?: string; formats?: Formats }): boolean {
  frame?.remove()
  const f = document.createElement('iframe')
  f.setAttribute('aria-hidden', 'true')
  f.tabIndex = -1
  f.title = opts.title
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'
  document.body.appendChild(f)
  frame = f
  const win = f.contentWindow, doc = f.contentDocument
  if (!win || !doc || typeof win.print !== 'function') { f.remove(); frame = undefined; return false }
  fillPrintDoc(doc, blocks, opts)
  win.addEventListener('afterprint', () => { setTimeout(() => { if (frame === f) { f.remove(); frame = undefined } }, 500) })
  win.focus()
  win.print()
  return true
}
