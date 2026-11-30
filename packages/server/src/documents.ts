import type { UIMessage } from 'ai'
import { decodeDataUrl } from './files.js'

/** Pictures the chat takes by default. */
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
export const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
export const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
export const ODT = 'application/vnd.oasis.opendocument.text'
export const ODS = 'application/vnd.oasis.opendocument.spreadsheet'
export const ODP = 'application/vnd.oasis.opendocument.presentation'
/** Text files Teovo reads itself, as UTF-8. */
export const TEXT_TYPES = ['text/plain', 'text/markdown', 'text/csv', 'text/tab-separated-values', 'application/json'] as const
/** Files Teovo reads into their words: Word, PowerPoint, Excel, OpenDocument, RTF and HTML. */
export const OFFICE_TYPES = [DOCX, PPTX, XLSX, ODT, ODS, ODP, 'application/rtf', 'text/rtf', 'text/html'] as const
/**
 * Documents: PDFs, office files (Word, PowerPoint, Excel, OpenDocument, RTF, HTML) and text files. Everything but a
 * PDF is read into text on the server; a PDF goes to the model as it is (Gemini reads PDFs), unless the app's
 * `readText` turns it into text.
 */
export const DOCUMENT_TYPES = ['application/pdf', ...OFFICE_TYPES, ...TEXT_TYPES] as const

const NAMES: Record<string, string> = {
  [DOCX]: 'Word', [PPTX]: 'PowerPoint', [XLSX]: 'Excel', [ODT]: 'OpenDocument text', [ODS]: 'OpenDocument spreadsheet', [ODP]: 'OpenDocument presentation',
  'application/pdf': 'PDF', 'text/plain': 'text', 'text/markdown': 'Markdown', 'text/tab-separated-values': 'TSV', 'application/rtf': 'RTF', 'text/rtf': 'RTF', 'text/html': 'HTML',
}
/** A short name for a media type, for the user: "PDF", "Word", "PNG". */
export function typeName(type: string): string {
  return NAMES[type] ?? (type.split('/')[1] ?? type).toUpperCase()
}

/** A file as the app's reader gets it. */
export interface DocumentFile { mediaType: string; filename?: string; bytes: Uint8Array }

/** Reads a document into text: the app's own (e.g. PDFs with pdf.js). null or undefined: Teovo's own reading applies. */
export type ReadText = (file: DocumentFile) => Promise<string | null | undefined> | string | null | undefined

/** A document's text, kept in the message right after its file, so later questions can still use it. */
export interface DocumentPart { filename?: string; mediaType: string; text: string; cut?: boolean }

/** The most an office file may grow to when unpacked, all its parts together: a small file that unpacks to gigabytes is refused. */
const MAX_UNPACKED = 20 * 1024 * 1024

export class DocumentError extends Error {}

/**
 * The text of a Word or text file, or null for a type Teovo doesn't read as text (pictures, PDFs). Throws
 * DocumentError when the file can't be read.
 */
export async function documentText(mediaType: string, bytes: Uint8Array): Promise<string | null> {
  if ((TEXT_TYPES as readonly string[]).includes(mediaType)) return new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '')
  if (mediaType === DOCX) return wordText((await unzip(bytes, (n) => n === 'word/document.xml')).get('word/document.xml') ?? broken())
  if (mediaType === PPTX) {
    const parts = await unzip(bytes, (n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    if (!parts.size) broken()
    return [...parts].sort(([a], [b]) => byNumber(a, b)).map(([, xml], i) => `Slide ${i + 1}\n${drawingText(xml)}`).join('\n\n')
  }
  if (mediaType === XLSX) return sheetsText(await unzip(bytes, (n) => n === 'xl/workbook.xml' || n === 'xl/_rels/workbook.xml.rels' || n === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(n)))
  if (mediaType === ODT || mediaType === ODS || mediaType === ODP) return openDocumentText((await unzip(bytes, (n) => n === 'content.xml')).get('content.xml') ?? broken())
  if (mediaType === 'application/rtf' || mediaType === 'text/rtf') return rtfText(new TextDecoder('latin1').decode(bytes))
  if (mediaType === 'text/html') return htmlText(new TextDecoder('utf-8').decode(bytes))
  return null
}

const broken = (): never => { throw new DocumentError('broken') }
const byNumber = (a: string, b: string) => Number(/(\d+)\.xml$/.exec(a)?.[1] ?? 0) - Number(/(\d+)\.xml$/.exec(b)?.[1] ?? 0)
const tidy = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
const runs = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => decodeEntities(m[1]!.replace(/<[^>]+>/g, ''))).join('')

/** A slide's words: one line per paragraph (a:p), its text runs (a:t) joined. */
function drawingText(xml: string): string {
  return [...xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)].map((p) => runs(p[1]!, 'a:t')).filter((l) => l.trim()).join('\n')
}

/** A workbook's sheets, by name in the workbook's order, each row's cells split by tabs. */
function sheetsText(parts: Map<string, string>): string {
  const shared = [...(parts.get('xl/sharedStrings.xml') ?? '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => runs(m[1]!, 't'))
  const rels = new Map([...(parts.get('xl/_rels/workbook.xml.rels') ?? '').matchAll(/<Relationship\b[^>]*>/g)].map((m) => [/\bId="([^"]+)"/.exec(m[0])?.[1], /\bTarget="([^"]+)"/.exec(m[0])?.[1]?.replace(/^\/?(xl\/)?/, 'xl/')]))
  const named = [...(parts.get('xl/workbook.xml') ?? '').matchAll(/<sheet\b[^>]*>/g)].map((m) => ({ name: decodeEntities(/\bname="([^"]*)"/.exec(m[0])?.[1] ?? ''), path: rels.get(/\br:id="([^"]+)"/.exec(m[0])?.[1]) }))
  const sheets = named.filter((s) => s.path && parts.has(s.path)).length ? named.filter((s) => s.path && parts.has(s.path))
    : [...parts.keys()].filter((k) => /^xl\/worksheets\//.test(k)).sort(byNumber).map((path, i) => ({ name: `Sheet ${i + 1}`, path }))
  if (!sheets.length) broken()
  const col = (ref: string) => [.../^[A-Z]+/.exec(ref)?.[0] ?? 'A'].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1
  return sheets.map(({ name, path }) => {
    const rows = [...parts.get(path!)!.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map((r) => {
      const cells: string[] = []
      for (const c of r[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1] ?? '', inner = c[2] ?? ''
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1]
        const t = /\bt="(\w+)"/.exec(attrs)?.[1]
        const value = t === 's' ? shared[Number(v)] ?? '' : t === 'inlineStr' ? runs(inner, 't') : t === 'b' ? (v === '1' ? 'TRUE' : 'FALSE') : v !== undefined ? decodeEntities(v) : ''
        const at = col(/\br="([A-Z]+)\d+"/.exec(attrs)?.[1] ?? '')
        if (at >= 0 && at < 1000) cells[at] = value
      }
      return Array.from(cells, (x) => x ?? '').join('\t').replace(/\t+$/, '')
    }).filter((r) => r.trim())
    return `Sheet: ${name}\n${rows.join('\n')}`
  }).join('\n\n')
}

/** An OpenDocument file's words (content.xml): paragraphs and headings, a table's cells split by tabs. */
function openDocumentText(xml: string): string {
  return tidy(decodeEntities(xml
    .replace(/<office:(?:font-face-decls|automatic-styles)\b[\s\S]*?<\/office:(?:font-face-decls|automatic-styles)>/g, '')
    .replace(/<text:tab\/>/g, '\t')
    .replace(/<text:s(?:\s+text:c="(\d+)")?\s*\/>/g, (_m, n?: string) => ' '.repeat(Math.min(Number(n ?? 1), 100)))
    .replace(/<text:line-break\/>/g, '\n')
    .replace(/<\/text:p>\s*<\/table:table-cell>/g, '</table:table-cell>')   // a cell's last paragraph ends with the cell
    .replace(/<\/table:table-cell>/g, '\t')
    .replace(/<\/(?:text:p|text:h|table:table-row)>/g, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/\t+\n/g, '\n'))
}

/** An RTF file's words: groups that hold no text (fonts, colours, pictures) dropped, escapes decoded. */
export function rtfText(rtf: string): string {
  let s = rtf.replace(/\{\\\*[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, '')
  s = s.replace(/\{\\(?:fonttbl|colortbl|stylesheet|info|pict)\b(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}/g, '')
  s = s.replace(/\\\r?\n/g, '\n').replace(/\\par[d]?\b ?/g, '\n').replace(/\\line\b ?/g, '\n').replace(/\\tab\b ?/g, '\t')
  s = s.replace(/\\'([0-9a-f]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
  // \uN then its delimiting space, and a '?' stand-in for readers without Unicode.
  s = s.replace(/\\u(-?\d+) ?\??/g, (_m, n: string) => String.fromCharCode((Number(n) + 65536) % 65536))
  s = s.replace(/\\[a-z]+-?\d* ?/gi, '').replace(/\\([{}\\])/g, '$1').replace(/[{}]/g, '')
  return tidy(s)
}

/** An HTML page's words: scripts, styles and comments dropped, block elements as line breaks. */
export function htmlText(html: string): string {
  return tidy(decodeEntities(html
    .replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(p|div|section|article|li|tr|h[1-6]|ul|ol|table|blockquote|pre|header|footer|main|nav)\b[^>]*>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \u00a0]+/g, ' ')))
}

/** The paragraphs of a Word document's XML, as plain text. Deleted (tracked) words and field codes are left out. */
export function wordText(xml: string): string {
  return decodeEntities(xml
    .replace(/<w:(delText|instrText)\b[^>]*>[\s\S]*?<\/w:\1>/g, '')
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:(br|cr)\b[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decodeEntities = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
  if (e[0] === '#') {
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
  }
  return ENTITIES[e] ?? all
})

/**
 * The entries of a zip (an office file is one) that `want` names, as text. Only stored and deflated entries, and at
 * most MAX_UNPACKED bytes for all of them together.
 */
async function unzip(zip: Uint8Array, want: (name: string) => boolean): Promise<Map<string, string>> {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
  // The end of the central directory is in the last 64 KB (after an optional comment).
  let end = -1
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) if (v.getUint32(i, true) === 0x06054b50) { end = i; break }
  if (end < 0) broken()
  const count = v.getUint16(end + 10, true)
  let at = v.getUint32(end + 16, true)
  const out = new Map<string, string>()
  const budget = { left: MAX_UNPACKED }
  for (let n = 0; n < count; n++) {
    if (at + 46 > zip.length || v.getUint32(at, true) !== 0x02014b50) broken()
    const method = v.getUint16(at + 10, true)
    const packed = v.getUint32(at + 20, true)
    const size = v.getUint32(at + 24, true)
    const nameLen = v.getUint16(at + 28, true)
    const skip = nameLen + v.getUint16(at + 30, true) + v.getUint16(at + 32, true)
    const local = v.getUint32(at + 42, true)
    const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLen))
    at += 46 + skip
    if (!want(name) || out.has(name)) continue
    if (size > budget.left) throw new DocumentError('too big')
    if (local + 30 > zip.length || v.getUint32(local, true) !== 0x04034b50) broken()
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true)
    const data = zip.subarray(start, start + packed)
    if (data.length !== packed) broken()
    if (method === 0) { budget.left -= data.length; out.set(name, new TextDecoder().decode(data)); continue }
    if (method !== 8) broken()
    out.set(name, await inflate(data, budget))
  }
  return out
}

async function inflate(data: Uint8Array, budget: { left: number }): Promise<string> {
  const reader = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
      if (total > budget.left) { await reader.cancel(); throw new DocumentError('too big') }
      chunks.push(value)
    }
  } catch (e) { throw e instanceof DocumentError ? e : new DocumentError('broken') }
  budget.left -= total
  const all = new Uint8Array(total)
  let o = 0
  for (const c of chunks) { all.set(c, o); o += c.length }
  return new TextDecoder().decode(all)
}

/**
 * Read the documents of a new message into text: each one that has text gets a `data-document` part right after its
 * file, cut to maxChars. Pictures and PDFs without text are left as they are. Returns a sentence for the user when a
 * file can't be read.
 */
export async function readDocuments(message: UIMessage, opts: { maxChars?: number; readText?: ReadText } = {}): Promise<UIMessage | { problem: string }> {
  const max = opts.maxChars ?? 30_000
  const parts: UIMessage['parts'] = []
  for (const p of message.parts) {
    parts.push(p)
    if (p.type !== 'file' || p.mediaType.startsWith('image/')) continue
    const data = decodeDataUrl(p.url)
    if (!data) continue
    const name = p.filename ? `“${p.filename}”` : 'That file'
    let text: string | null | undefined
    try {
      const file = { mediaType: data.mediaType, ...(p.filename ? { filename: p.filename } : {}), bytes: data.bytes }
      text = (await opts.readText?.(file)) ?? (await documentText(data.mediaType, data.bytes))
    } catch (e) {
      return { problem: e instanceof DocumentError && e.message === 'too big' ? `${name} is too big to read.` : `${name} couldn’t be read. Is it a ${typeName(data.mediaType)} file?` }
    }
    if (text === null || text === undefined) continue
    const cut = text.length > max
    const doc: DocumentPart = { ...(p.filename ? { filename: p.filename } : {}), mediaType: data.mediaType, text: cut ? text.slice(0, max) : text, ...(cut ? { cut: true } : {}) }
    parts.push({ type: 'data-document', data: doc } as UIMessage['parts'][number])
  }
  return { ...message, parts }
}

/** What the model reads for a document's text: its name, then the text fenced as outside text. */
export function documentForModel(d: DocumentPart, fence: (text: string, source: string) => string): string {
  const name = (d.filename ?? 'a document').replace(/[^\w .()-]/g, '').slice(0, 80)
  return `[Document “${name}” (${typeName(d.mediaType)})${d.cut ? ', only its start: it is longer' : ''}]\n${fence(d.text, 'document')}`
}
