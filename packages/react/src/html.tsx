import { useLayoutEffect, useRef, useState } from 'react'
import type { ViewProps } from './views.js'

/**
 * Model-written HTML (decision 0009), drawn in an `<iframe sandbox="">`: no scripts, no forms, no popups, no
 * navigation of the page, no same-origin access, and a Content-Security-Policy that loads nothing. The markup is
 * checked again here (the same rules as @teovo/server html-view.ts; keep the two in step) and nothing is drawn when
 * it fails. Actions are the panel's own chips, outside the frame.
 */
export interface HtmlData { title: string; summary: string; html: string; height?: number; actions?: { label: string; ask: string }[] }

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

/** True when the markup has nothing that runs, loads, links out or asks for input. */
export function safeMarkup(html: unknown, maxChars = 200_000): html is string {
  if (typeof html !== 'string' || !html.trim() || html.length > maxChars) return false
  if (BAD_TAG.test(html) || HANDLER.test(tagsOf(html)) || SCHEME.test(html) || CSS_BAD.test(html) || SVG_HREF_ANIM.test(html)) return false
  for (const m of html.matchAll(URL_ATTR)) if (!SAFE_URL.test(m[2]!.replace(/^["']|["']$/g, '').trim())) return false
  for (const m of html.matchAll(CSS_URL)) if (!SAFE_URL.test(m[2]!.trim())) return false
  return true
}

export const HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'"

/** A colour from the panel's theme, only if it is a plain colour (it goes into the frame's style). */
const colour = (v: string) => (/^[#(),.%\w\s-]{1,60}$/.test(v.trim()) ? v.trim() : '')

const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * The frame's whole document: Teovo's policy first, the panel's colours, then the model's markup. The same document
 * is the saved web page (its policy goes with it, so opened from a disk it still loads and runs nothing); `title`
 * names it.
 */
export function htmlDocument(html: string, theme: Record<string, string> = {}, title?: string): string {
  const vars = Object.entries(theme).map(([k, v]) => (colour(v) ? `--tv-${k}:${colour(v)};` : '')).join('')
  return '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${HTML_CSP}">` +
    (title ? `<title>${escapeText(title.slice(0, 200))}</title>` : '') +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    `<style>:root{color-scheme:light dark;--tv-fg:#1f2328;--tv-muted:#6b7280;--tv-bg:#fff;--tv-border:#e5e7eb;--tv-accent:#b4532a;${vars}}` +
    'html,body{margin:0}body{padding:8px;font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--tv-fg);background:var(--tv-bg);overflow-wrap:break-word}' +
    '*{box-sizing:border-box}svg{max-width:100%;height:auto}</style></head><body>' + html + '</body></html>'
}

const THEME = ['fg', 'muted', 'bg', 'border', 'accent'] as const

export function Html({ part, current, ask, expanded }: ViewProps<HtmlData>) {
  const d = part.data
  const box = useRef<HTMLDivElement>(null)
  // Read the panel's colours first and only then make the frame, so it loads once (a frame whose document is
  // replaced while the phone sheet moves was seen left blank).
  const [theme, setTheme] = useState<Record<string, string> | null>(null)
  useLayoutEffect(() => {
    if (!box.current || typeof getComputedStyle !== 'function') { setTheme({}); return }
    const s = getComputedStyle(box.current)
    setTheme(Object.fromEntries(THEME.map((k) => [k, s.getPropertyValue(`--tv-${k}`)]).filter(([, v]) => v)))
  }, [])
  const ok = d && typeof d.title === 'string' && safeMarkup(d.html)
  const height = typeof d?.height === 'number' ? Math.min(Math.max(d.height, 120), 800) : 360
  return (
    <div className={`tv-html${expanded ? ' tv-html-expanded' : ''}`} ref={box}>
      {ok ? (
        <>
          {d.title ? <div className="tv-html-title">{d.title}</div> : null}
          {theme ? <iframe className="tv-html-frame" title={`${d.title}: ${d.summary ?? ''}`} sandbox="" referrerPolicy="no-referrer"
            srcDoc={htmlDocument(d.html, theme)} style={expanded ? undefined : { height }} /> : <div className="tv-html-frame" style={expanded ? undefined : { height }} aria-hidden="true" />}
          <div className="tv-html-note">{part.outside ? 'Drawn by the assistant after reading outside text' : 'Drawn by the assistant'}</div>
          {d.actions?.length && current ? (
            <div className="tv-html-actions">
              {d.actions.slice(0, 4).filter((a) => a && typeof a.label === 'string' && typeof a.ask === 'string').map((a, i) => (
                <button key={i} type="button" className="tv-chip" onClick={() => ask(a.ask.slice(0, 200))}>{a.label.slice(0, 40)}</button>
              ))}
            </div>
          ) : null}
        </>
      ) : (
        <div className="tv-html-refused" role="note">{d?.summary ? `${d.summary} (The drawing can’t be shown here.)` : 'This drawing can’t be shown here.'}</div>
      )}
    </div>
  )
}
