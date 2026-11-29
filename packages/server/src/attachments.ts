import type { UIMessage } from 'ai'
import { IMAGE_TYPES, typeName, type ReadText } from './documents.js'

/** Pictures and documents the user may attach, e.g. a photo of a bill, a screenshot, a PDF or a Word file. */
export interface AttachmentRules {
  /**
   * Media types allowed. Default: JPEG, PNG and WebP images (IMAGE_TYPES). Add DOCUMENT_TYPES for PDFs, Word (.docx)
   * and text files (plain, Markdown, CSV, JSON): `types: [...IMAGE_TYPES, ...DOCUMENT_TYPES]`.
   */
  types?: readonly string[]
  /** Largest file, in bytes, after base64 decoding. Default 5 MB. */
  maxBytes?: number
  /** Files per message. Default 4. */
  maxFiles?: number
  /**
   * The most of each document's text the model reads, in characters; the rest is cut and the model is told. Default
   * 30,000. The text is kept with the message, so later questions in the conversation can still use it.
   */
  maxTextChars?: number
  /**
   * The app's own reader for documents, tried first: return the text, or null to leave it to Teovo. Teovo reads Word
   * and text files itself; a PDF goes to the model as it is (Gemini reads PDFs), so give this to read PDFs with your
   * own library (pdf.js) when a model that can't read them may answer.
   */
  readText?: ReadText
}

const DEFAULT_TYPES: readonly string[] = IMAGE_TYPES

/**
 * Check a user message's parts. Files must be inline data: URLs (never a link the server would fetch), of an allowed
 * type and size. Returns a sentence for the user when something is wrong, else null.
 */
export function checkMessage(message: UIMessage, rules: AttachmentRules | undefined): string | null {
  if (typeof message.id !== 'string' || !message.id || message.id.length > 100) return 'Send one user message with some text.'
  if (message.parts.some((p) => !p || typeof p !== 'object' || (p.type === 'text' && typeof (p as { text?: unknown }).text !== 'string') ||
    (p.type === 'file' && (typeof (p as { url?: unknown }).url !== 'string' || ((p as { filename?: unknown }).filename !== undefined && typeof (p as { filename?: unknown }).filename !== 'string'))))) {
    return 'Send text, and pictures if this assistant takes them.'
  }
  const files = message.parts.filter((p) => p.type === 'file') as { mediaType?: string; url?: string; filename?: string }[]
  const hasText = message.parts.some((p) => p.type === 'text' && p.text.trim())
  const other = message.parts.filter((p) => p.type !== 'text' && p.type !== 'file')
  if (other.length) return 'Send text, and pictures if this assistant takes them.'
  if (!files.length) return hasText ? null : 'Send one user message with some text.'
  if (!rules) return 'This assistant doesn’t take attachments.'
  const types = rules.types ?? DEFAULT_TYPES
  const maxBytes = rules.maxBytes ?? 5 * 1024 * 1024
  if (files.length > (rules.maxFiles ?? 4)) return `Attach at most ${rules.maxFiles ?? 4} files at a time.`
  for (const f of files) {
    const name = f.filename ? `“${f.filename}”` : 'That file'
    const m = /^data:([\w.+-]+\/[\w.+-]+);base64,([A-Za-z0-9+/=\s]*)$/.exec(f.url ?? '')
    if (!m) return `${name} must be sent with the message, not as a link.`
    if (!types.includes(m[1]!) || (f.mediaType && f.mediaType !== m[1])) return `${name} isn’t a type this assistant reads (${[...new Set(types.map(typeName))].join(', ')}).`
    const bytes = Math.floor((m[2]!.replace(/\s/g, '').length * 3) / 4)
    if (bytes > maxBytes) return `${name} is too big. The limit is ${Math.round(maxBytes / 1024 / 1024)} MB.`
  }
  return null
}
