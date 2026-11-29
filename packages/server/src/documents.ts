import type { UIMessage } from 'ai'
import { decodeDataUrl } from './files.js'

/** Pictures the chat takes by default. */
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
export const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
/** Text files Teovo reads itself, as UTF-8. */
export const TEXT_TYPES = ['text/plain', 'text/markdown', 'text/csv', 'application/json'] as const
/**
 * Documents: PDFs, Word (.docx) and text files. Word and text files are read into text on the server; a PDF goes to
 * the model as it is (Gemini reads PDFs), unless the app's `readText` turns it into text.
 */
export const DOCUMENT_TYPES = ['application/pdf', DOCX, ...TEXT_TYPES] as const

/** A short name for a media type, for the user: "PDF", "Word", "PNG". */
export function typeName(type: string): string {
  if (type === DOCX) return 'Word'
  if (type === 'application/pdf') return 'PDF'
  if (type === 'text/plain') return 'text'
  if (type === 'text/markdown') return 'Markdown'
  return (type.split('/')[1] ?? type).toUpperCase()
}

/** A file as the app's reader gets it. */
export interface DocumentFile { mediaType: string; filename?: string; bytes: Uint8Array }

/** Reads a document into text: the app's own (e.g. PDFs with pdf.js). null or undefined: Teovo's own reading applies. */
export type ReadText = (file: DocumentFile) => Promise<string | null | undefined> | string | null | undefined

/** A document's text, kept in the message right after its file, so later questions can still use it. */
export interface DocumentPart { filename?: string; mediaType: string; text: string; cut?: boolean }

/** The most a Word file may grow to when unpacked: a small file that unpacks to gigabytes is refused. */
const MAX_UNPACKED = 20 * 1024 * 1024

export class DocumentError extends Error {}

/**
 * The text of a Word or text file, or null for a type Teovo doesn't read as text (pictures, PDFs). Throws
 * DocumentError when the file can't be read.
 */
export async function documentText(mediaType: string, bytes: Uint8Array): Promise<string | null> {
  if ((TEXT_TYPES as readonly string[]).includes(mediaType)) return new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '')
  if (mediaType === DOCX) return wordText(await unzipEntry(bytes, 'word/document.xml'))
  return null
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

/** One file out of a zip (a .docx is one), as text. Only stored and deflated entries, at most MAX_UNPACKED bytes. */
async function unzipEntry(zip: Uint8Array, name: string): Promise<string> {
  const bad = () => new DocumentError('broken')
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
  // The end of the central directory is in the last 64 KB (after an optional comment).
  let end = -1
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) if (v.getUint32(i, true) === 0x06054b50) { end = i; break }
  if (end < 0) throw bad()
  const count = v.getUint16(end + 10, true)
  let at = v.getUint32(end + 16, true)
  const want = new TextEncoder().encode(name)
  for (let n = 0; n < count; n++) {
    if (at + 46 > zip.length || v.getUint32(at, true) !== 0x02014b50) throw bad()
    const method = v.getUint16(at + 10, true)
    const packed = v.getUint32(at + 20, true)
    const size = v.getUint32(at + 24, true)
    const nameLen = v.getUint16(at + 28, true)
    const skip = nameLen + v.getUint16(at + 30, true) + v.getUint16(at + 32, true)
    const local = v.getUint32(at + 42, true)
    const entry = zip.subarray(at + 46, at + 46 + nameLen)
    at += 46 + skip
    if (entry.length !== want.length || !entry.every((b, i) => b === want[i])) continue
    if (size > MAX_UNPACKED) throw new DocumentError('too big')
    if (local + 30 > zip.length || v.getUint32(local, true) !== 0x04034b50) throw bad()
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true)
    const data = zip.subarray(start, start + packed)
    if (data.length !== packed) throw bad()
    if (method === 0) return new TextDecoder().decode(data)
    if (method !== 8) throw bad()
    return inflate(data)
  }
  throw bad()
}

async function inflate(data: Uint8Array): Promise<string> {
  const reader = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
      if (total > MAX_UNPACKED) { await reader.cancel(); throw new DocumentError('too big') }
      chunks.push(value)
    }
  } catch (e) { throw e instanceof DocumentError ? e : new DocumentError('broken') }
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
