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
 */
export interface LinkRules {
  /** Other sites a reply may link to, e.g. ['docs.example.com', '*.example.com'], or '*' for any. Default: none. */
  hosts?: readonly string[] | '*'
  /** This reply read outside text (a note, a picture, a web page): only links to this app's own site. */
  outside?: boolean
}

export function Markdown({ text, links }: { text: string; links?: LinkRules }) {
  return <div className="tv-md">{blocks(text, links ?? {})}</div>
}

/** Whether a reply may link to this address, and the host to show beside it ('' for this app's own pages). */
export function linkCheck(href: string, rules: LinkRules, here: string | undefined = globalThis.location?.host): { ok: boolean; host: string } {
  if (/^mailto:/i.test(href)) return { ok: !rules.outside, host: '' }
  if (!/^https?:\/\//i.test(href)) return { ok: false, host: '' }
  let host: string
  try { host = new URL(href).host.toLowerCase() } catch { return { ok: false, host: '' } }
  if (here && host === here.toLowerCase()) return { ok: true, host: '' }
  if (rules.outside) return { ok: false, host }
  const hosts = rules.hosts ?? []
  const ok = hosts === '*' || hosts.some((h) => {
    const x = h.toLowerCase()
    return x.startsWith('*.') ? host.endsWith(x.slice(1)) : host === x
  })
  return { ok, host }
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
      const { ok, host } = linkCheck(m[3]!, links)
      const shown = host && !m[2].toLowerCase().includes(host)
      out.push(ok
        ? <Fragment key={k}><a href={m[3]} target="_blank" rel="noopener noreferrer">{m[2]}</a>{shown ? <span className="tv-link-host"> ({host})</span> : null}</Fragment>
        : `${m[2]} (${m[3]})`)
    }
    else if (m[4] !== undefined || m[5] !== undefined) out.push(<strong key={k}>{inline(m[4] ?? m[5]!)}</strong>)
    else out.push(<em key={k}>{inline(m[6] ?? m[7]!)}</em>)
    last = re.lastIndex
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}
