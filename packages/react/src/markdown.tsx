import { Fragment, type ReactNode } from 'react'

/**
 * A small Markdown renderer for replies: paragraphs, line breaks, headings, bullet and numbered lists, bold,
 * italics, inline code, code blocks and links. It builds React elements and never inserts HTML, so a reply can't
 * carry a script or a fake form. Links open in a new tab and must be http(s) or mailto.
 *
 * A link is also a way to send data out of the app: injected text can ask the model for a link with a customer's
 * phone number in its address. So a link is drawn only to this app's own site or to a host in `links.hosts`, its real
 * host is shown beside it, and a reply that read outside text (`links.outside`) links only to this app. Any other link
 * is shown as plain text, address and all, so the user sees where it would go.
 *
 * "This app's own site" means the same origin, scheme included: http:// to an https app is another site. A mailto
 * link is drawn only to this app's domain or a host in `links.hosts`, without its ?subject/body/cc/bcc, and with the
 * address shown beside it. In a reply that read outside text, links to this app lose their query and #fragment too.
 */
export interface LinkRules {
  /** Other sites a reply may link to, e.g. ['docs.example.com', '*.example.com'], or '*' for any. Default: none. */
  hosts?: readonly string[] | '*'
  /** This reply read outside text (a note, a picture, a web page): only links to this app's own site. */
  outside?: boolean
}

export function Markdown({ text, links }: { text: string; links?: LinkRules }) {
  return <div className="tv-md">{quoted(text, links ?? {})}</div>
}

// The server fences outside text with <untrusted-xxxxxxxx source="…"> … </untrusted-xxxxxxxx> for the model. Models
// sometimes copy those markers into the reply when they quote a note. They never reach the screen as markup: a
// fenced part is shown as a quote labelled with where it came from, with the outside-text link rules, and a stray or
// half-streamed marker is dropped.
const OPEN = /<\s*untrusted-[0-9a-f]{8}\s+source=\\*"([^"\\]{0,40})\\*"\s*>/i
const CLOSE = /<\s*\/\s*untrusted-[0-9a-f]{8}\s*>/i
const STRAY = /<\s*\/?\s*untrusted-[^>]{0,80}>|<\s*\/?\s*untrusted[^>]*$/gi

function quoted(text: string, links: LinkRules): ReactNode[] {
  const out: ReactNode[] = []
  let rest = text
  for (;;) {
    const open = OPEN.exec(rest)
    if (!open) break
    const before = rest.slice(0, open.index)
    const after = rest.slice(open.index + open[0].length)
    const close = CLOSE.exec(after)
    const inner = close ? after.slice(0, close.index) : after
    if (before.trim()) out.push(<Fragment key={out.length}>{blocks(before.replace(STRAY, ''), links)}</Fragment>)
    out.push(
      <blockquote key={out.length} className="tv-md-outside">
        <span className="tv-md-outside-from">From {open[1]?.trim() || 'outside text'}</span>
        {blocks(inner.replace(STRAY, ''), { ...links, outside: true })}
      </blockquote>,
    )
    rest = close ? after.slice(close.index + close[0].length) : ''
  }
  if (rest.trim()) out.push(<Fragment key={out.length}>{blocks(rest.replace(STRAY, ''), links)}</Fragment>)
  return out
}

/**
 * Whether a reply may link to this address, the host to show beside it ('' for this app's own pages; the address for
 * mailto) and the address to link to (`href`: a mailto without its query, an own-site link in an outside reply
 * without its query). `here` is this app's origin, e.g. 'https://shop.test'.
 */
export function linkCheck(href: string, rules: LinkRules, here: string | undefined = globalThis.location?.origin): { ok: boolean; host: string; href: string } {
  const no = (host = '') => ({ ok: false, host, href })
  let own: URL | undefined
  try { own = here ? new URL(here) : undefined } catch { /* no origin: nothing is this app's */ }
  const allowed = (host: string) => {
    const hosts = rules.hosts ?? []
    return hosts === '*' || hosts.some((h) => {
      const x = h.toLowerCase()
      return x.startsWith('*.') ? host.endsWith(x.slice(1)) : host === x
    })
  }
  if (/^mailto:/i.test(href)) {
    if (rules.outside) return no()
    // Only the address: ?subject=, &body=, &cc= and &bcc= are a way to carry data out, or to copy someone in.
    let to: string
    try { to = decodeURIComponent(href.slice(7).split('?')[0]!).trim() } catch { return no() }
    if (!/^[^\s@,;:<>()"]+@[a-z0-9-]+(\.[a-z0-9-]+)*$/i.test(to)) return no()
    const domain = to.split('@')[1]!.toLowerCase()
    const ok = (own && domain === own.hostname.toLowerCase()) || allowed(domain)
    return ok ? { ok: true, host: to, href: `mailto:${to}` } : no(to)
  }
  if (!/^https?:\/\//i.test(href)) return no()
  let url: URL
  try { url = new URL(href) } catch { return no() }
  const host = url.host.toLowerCase()
  if (own && url.origin === own.origin) {
    // An outside reply may still link to the app's pages, but not with data tucked into the query or fragment.
    return { ok: true, host: '', href: rules.outside ? `${url.origin}${url.pathname}` : href }
  }
  if (rules.outside) return no(host)
  return { ok: allowed(host), host, href }
}

function blocks(text: string, links: LinkRules): ReactNode[] {
  const inline = (t: string) => inlineWith(t, links)
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: ReactNode[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (!line.trim()) { i++; continue }
    if (line.startsWith('```')) {
      const code: string[] = []
      i++
      while (i < lines.length && !lines[i]!.startsWith('```')) code.push(lines[i++]!)
      i++
      out.push(<pre key={out.length}><code>{code.join('\n')}</code></pre>)
      continue
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/.test(lines[i + 1] ?? '')) {
      const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
      const head = cells(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!)) rows.push(cells(lines[i++]!))
      out.push(
        <div key={out.length} className="tv-md-table"><table>
          <thead><tr>{head.map((c, k) => <th key={k}>{inline(c)}</th>)}</tr></thead>
          <tbody>{rows.map((r, k) => <tr key={k}>{head.map((_, j) => <td key={j}>{inline(r[j] ?? '')}</td>)}</tr>)}</tbody>
        </table></div>,
      )
      continue
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line)
    if (h) { out.push(<p key={out.length} className="tv-md-h"><strong>{inline(h[2]!)}</strong></p>); i++; continue }
    if (/^\s*[-*•]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line)
      const items: string[] = []
      const item = ordered ? /^\s*\d+[.)]\s+(.*)$/ : /^\s*[-*•]\s+(.*)$/
      while (i < lines.length && item.test(lines[i]!)) items.push(item.exec(lines[i++]!)![1]!)
      const li = items.map((t, k) => <li key={k}>{inline(t)}</li>)
      out.push(ordered ? <ol key={out.length}>{li}</ol> : <ul key={out.length}>{li}</ul>)
      continue
    }
    // The first line always belongs to the paragraph, so a line that looks like (but isn't) a table can't stall the loop.
    const para: string[] = [lines[i++]!]
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,6}\s|```|\s*[-*•]\s+|\s*\d+[.)]\s+|\s*\|.*\|\s*$)/.test(lines[i]!)) para.push(lines[i++]!)
    out.push(<p key={out.length}>{para.map((l, k) => <Fragment key={k}>{k > 0 ? <br /> : null}{inline(l)}</Fragment>)}</p>)
  }
  return out
}

function inlineWith(text: string, links: LinkRules): ReactNode[] {
  const inline = (t: string) => inlineWith(t, links)
  const out: ReactNode[] = []
  // Code first, then links, bold, italics. Each match is drawn as an element; everything else stays text.
  const re = /`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|_([^_\s][^_]*)_/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const k = out.length
    if (m[1] !== undefined) out.push(<code key={k}>{m[1]}</code>)
    else if (m[2] !== undefined) {
      const { ok, host, href } = linkCheck(m[3]!, links)
      const shown = host && !m[2].toLowerCase().includes(host.toLowerCase())
      out.push(ok
        ? <Fragment key={k}><a href={href} target="_blank" rel="noopener noreferrer">{m[2]}</a>{shown ? <span className="tv-link-host"> ({host})</span> : null}</Fragment>
        : `${m[2]} (${m[3]})`)
    }
    else if (m[4] !== undefined || m[5] !== undefined) out.push(<strong key={k}>{inline(m[4] ?? m[5]!)}</strong>)
    else out.push(<em key={k}>{inline(m[6] ?? m[7]!)}</em>)
    last = re.lastIndex
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}
