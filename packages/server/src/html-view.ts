import { z } from 'zod'
import { defineView, type TeovoView } from './views.js'

/**
 * Model-written HTML (decision 0009): a drawing the fixed views can't make (a timeline, a calendar, a heat map, a
 * diagram), shown in a frame with no scripts, no network and no reach into the page. The same check runs in the
 * panel (@teovo/react html.tsx); keep the two in step.
 */
export interface HtmlConfig {
  /** The most characters of markup in one drawing. Default 30 000. */
  maxChars?: number
  /** The most drawings in one reply. Default 2. */
  perReply?: number
}

export const HTML_DEFAULTS = { maxChars: 30_000, perReply: 2 } as const

/** What `html: true | {…}` turns into, or null when off. */
export function htmlOptions(html: boolean | HtmlConfig | undefined): Required<HtmlConfig> | null {
  if (!html) return null
  const o = html === true ? {} : html
  return { maxChars: Math.min(Math.max(o.maxChars ?? HTML_DEFAULTS.maxChars, 1000), 200_000), perReply: Math.min(Math.max(o.perReply ?? HTML_DEFAULTS.perReply, 1), 10) }
}

const BAD_TAG = /<\s*\/?\s*(script|iframe|frame|frameset|object|embed|form|input|button|textarea|select|option|base|meta|link|portal|applet|audio|video|source|track|noscript|template|isindex|keygen)\b/i
const HANDLER = /[\s/"'`]on[a-z]+\s*=/i
const URL_ATTR = /(?:^|[\s/"'`])(href|src|srcset|action|formaction|poster|background|ping|xlink:href|data|codebase|cite|longdesc|lowsrc|dynsrc|manifest|archive|classid|srcdoc)\s*=\s*("[^"]*"|'[^']*'|[^\s>]*)/gi
const SAFE_URL = /^(#[^\s"'<>]*|data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]*)$/i
const CSS_URL = /url\s*\(\s*(['"]?)([^'")]*)/gi
const SCHEME = /(java|vb)script\s*:/i
const CSS_BAD = /@import|expression\s*\(|image-set\s*\(|\\[0-9a-f]/i
const SVG_HREF_ANIM = /attributeName\s*=\s*["']?(xlink:)?href/i

/** The tags' own text (from < to its >, quotes respected, as a browser reads them), without the text between them. */
function tagsOf(html: string): string {
  let out = '', i = 0
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt < 0) break
    if (!/[a-z/!?]/i.test(html[lt + 1] ?? '')) { i = lt + 1; continue }
    let j = lt + 1, q = ''
    for (; j < html.length; j++) {
      const c = html[j]!
      if (q) { if (c === q) q = '' } else if (c === '"' || c === "'") q = c
      else if (c === '>') break
    }
    out += html.slice(lt, j + 1) + ' '
    i = j + 1
  }
  return out
}

/**
 * Why this markup can't be shown, or null when it can. Refuses anything that runs, loads or sends: script and
 * embedding tags, form controls, event handlers, links and sources other than `#…` or an inline picture, CSS that
 * loads (`url()` other than `#…` or an inline picture, `@import`, `image-set`, escapes) and script schemes.
 */
export function checkMarkup(html: string, maxChars: number = HTML_DEFAULTS.maxChars): string | null {
  if (typeof html !== 'string' || !html.trim()) return 'The drawing is empty.'
  if (html.length > maxChars) return `The drawing is ${html.length} characters; at most ${maxChars}. Draw less, or use a table or chart.`
  const tag = BAD_TAG.exec(html)
  if (tag) return `<${tag[1]!.toLowerCase()}> is not allowed: the drawing can't run, load, link or ask for input. Use plain HTML, CSS and SVG; the person acts through actions or by asking.`
  if (HANDLER.test(tagsOf(html))) return 'Event handlers (onclick=…) are not allowed: the drawing runs no scripts. Use CSS (:hover, <details>) for anything that opens.'
  if (SCHEME.test(html)) return 'Script links are not allowed.'
  for (const m of html.matchAll(URL_ATTR)) {
    const value = m[2]!.replace(/^["']|["']$/g, '').trim()
    if (!SAFE_URL.test(value)) return `${m[1]}="${value.slice(0, 40)}" is not allowed: the drawing loads and links nothing. Use #ids for links inside it, and give pictures as data:image/png;base64 (or leave them out).`
  }
  for (const m of html.matchAll(CSS_URL)) {
    if (!SAFE_URL.test(m[2]!.trim())) return `url(${m[2]!.slice(0, 40)}) is not allowed: the drawing loads nothing. Use colours, gradients and SVG instead.`
  }
  if (CSS_BAD.test(html)) return 'That CSS is not allowed (@import, image-set, expression or escapes). Write plain CSS.'
  if (SVG_HREF_ANIM.test(html)) return 'Animating a link is not allowed.'
  return null
}

/**
 * The policy the frame's document starts with: nothing loads but inline styles and inline pictures. A policy the
 * markup adds can only narrow it (and <meta> is refused anyway).
 */
export const HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'"

const action = z.object({
  label: z.string().min(1).max(40).describe('The chip, e.g. "Show unpaid orders"'),
  ask: z.string().min(1).max(200).describe('What the person sends when they tap it, in their words'),
})

export interface HtmlData { title: string; summary: string; html: string; height?: number; actions?: { label: string; ask: string }[] }

/** The html view, built from the app's limits. Added by `html: true`; not in builtinViews. */
export function htmlView(opts: Required<HtmlConfig> = HTML_DEFAULTS): TeovoView<HtmlData> {
  return defineView<HtmlData>({
    name: 'html',
    description: 'Draw something the other views can\'t: a timeline, a week calendar, a heat map, a diagram, a floor plan, a styled layout. ' +
      'Write HTML with a <style> block and inline SVG, from what your tools returned; use show_chart, show_table or show_tiles when they fit. ' +
      'It runs no scripts and loads nothing: no <script>, no on…= handlers, no forms or buttons, no links or images from anywhere (only #ids and data:image/png;base64). ' +
      'Colours: var(--tv-fg), var(--tv-muted), var(--tv-bg), var(--tv-border), var(--tv-accent). Width is about 360 px on a phone: let it wrap. ' +
      'You write every number yourself here: money as the tools gave it, with its currency sign and the person\'s usual separators (₹2,400, never ₹0.024 lakh). ' +
      'The title is shown above the drawing: don\'t repeat it inside. Give a one or two sentence summary of what it shows, and up to 4 actions the person can tap to ask the next thing. Never draw buttons that look like the app\'s or a card\'s.',
    data: z.object({
      title: z.string().min(1).max(120),
      summary: z.string().min(1).max(400).describe('What the drawing shows, in a sentence or two: read aloud, shared and printed in its place'),
      html: z.string().describe('The body: HTML, a <style> block and inline SVG'),
      height: z.number().int().min(120).max(800).describe('The frame\'s height in px: what this drawing needs at about 360 px wide, worked out from what you drew, not guessed. ' +
        'Add it up: 16 for the padding; about 22 for each line of text, where a line holds about 45 characters at that width, so longer text takes more lines; ' +
        '36 for each row of grid cells or calendar days; the padding, borders and gaps of each box or card (often 20–30); and the height of each SVG. ' +
        'A header and 4 rows of calendar days is about 16 + 22 + 4 × 36 = 182. Then add about 10% and round up: a little space under it is better than a drawing cut off; much more leaves a blank gap.'),
      actions: z.array(action).max(4).optional(),
    }).superRefine((d, ctx) => {
      const problem = checkMarkup(d.html, opts.maxChars)
      if (problem) ctx.addIssue({ code: 'custom', path: ['html'], message: problem })
    }),
  })
}
