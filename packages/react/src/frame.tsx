// One frame around every view and picture in a message: Full screen, and Download with the files that suit it
// (a picture as its file; a table as CSV; a chart as PNG, SVG and CSV; a drawing as a web page; an app's view through
// its own export, or a picture of what it shows). All of it is made in the browser from what the reply already shows.
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Formats, View } from './types.js'
import { useLabels, type Labels } from './labels.js'
import { blocksPicture, elementPicture, fileName, printBlocks, saveFile, shareFile, sheetCsv, sheetTsv, viewBlocks, viewSheet } from './share.js'
import { htmlDocument, safeMarkup } from './html.js'

/** One thing the Download button offers. */
export interface Download {
  /** What the menu says, e.g. 'CSV, for a spreadsheet'. */
  label: string
  /** The file, made when the person picks it, and saved under `name`. */
  file?: () => Blob | Promise<Blob>
  /** The saved file's name. Default: the view's title, with an extension from the file's type. */
  name?: string
  /** On a phone, hand the file to the share sheet (WhatsApp) instead of saving it. Default false. */
  share?: boolean
  /** Instead of a file: do this (copy, print). Throw an Error to show its message. */
  run?: () => void | Promise<void>
  /** What is said once it worked. Default the `saved` label; '' says nothing (the print window speaks for itself). */
  done?: string
}

const svg = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
)
const icons = {
  expand: svg(<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />),
  save: svg(<><path d="M12 3v12M8 11l4 4 4-4" /><path d="M5 20h14" /></>),
  cross: svg(<path d="M6 6l12 12M18 6L6 18" />),
  check: svg(<path d="M5 12l5 5 9-10" />),
}

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'text/csv': 'csv', 'text/html': 'html', 'application/pdf': 'pdf' }
/** The usual extension for a file type: png for image/png. */
export const extensionOf = (type: string) => EXT[type.split(';')[0]!.trim()] ?? type.split('/')[1]?.replace(/[^a-z0-9]/gi, '').slice(0, 8) ?? 'bin'

export interface DownloadMenuProps {
  /** What it offers. One thing: a single button that saves it. Several: a menu. */
  items: Download[]
  /** What is being saved, for the button's name and the default file name. */
  title?: string
}

/** The Download button: one file, or a menu of them (arrow keys move, Escape closes). */
export function DownloadMenu({ items, title }: DownloadMenuProps) {
  const labels = useLabels()
  const [open, setOpen] = useState(false)
  const [said, setSaid] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const id = useId()
  useEffect(() => {
    if (!open) return
    menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()
    const away = (e: MouseEvent) => { if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  useEffect(() => { if (!said) return; const t = setTimeout(() => setSaid(''), 1600); return () => clearTimeout(t) }, [said])
  if (!items.length) return null

  async function pick(d: Download) {
    if (open) { setOpen(false); button.current?.focus() }
    setError(undefined)
    setBusy(true)
    try {
      if (d.run) await d.run()
      else if (d.file) {
        const blob = await d.file()
        const name = d.name ?? fileName(title, extensionOf(blob.type || 'application/octet-stream'), 'download')
        if (d.share) { if (await shareFile(blob, name) === 'cancelled') return } else saveFile(blob, name)
      }
      setSaid(d.done ?? labels.saved)
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : labels.failed)
    } finally { setBusy(false) }
  }
  function keys(e: ReactKeyboardEvent) {
    const all = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])
    const at = all.indexOf(document.activeElement as HTMLButtonElement)
    const to = e.key === 'ArrowDown' ? (at + 1) % all.length : e.key === 'ArrowUp' ? (at - 1 + all.length) % all.length : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : -1
    if (to >= 0) { e.preventDefault(); all[to]?.focus() }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); button.current?.focus() }
    else if (e.key === 'Tab') setOpen(false)
  }

  const one = items.length === 1 ? items[0]! : undefined
  return (
    <span className="tv-download" data-show={error || said || open ? '' : undefined}>
      <button ref={button} type="button" className="tv-frame-btn" disabled={busy}
        aria-label={one ? `${labels.download}: ${one.label}` : labels.download} title={said || (one ? one.label : labels.download)}
        {...(one ? {} : { 'aria-haspopup': 'menu' as const, 'aria-expanded': open, 'aria-controls': open ? id : undefined })}
        onClick={() => { if (one) void pick(one); else { setError(undefined); setOpen(!open) } }}>
        {said ? icons.check : icons.save}
      </button>
      {open ? (
        <div ref={menu} id={id} className="tv-menu" role="menu" aria-label={title ? `${labels.download}: ${title}` : labels.download} onKeyDown={keys}>
          {items.map((d) => <button key={d.label} type="button" role="menuitem" tabIndex={-1} onClick={() => void pick(d)}>{d.label}</button>)}
        </div>
      ) : null}
      {error ? <span className="tv-error tv-frame-error" role="alert">{error}</span> : null}
      <span className="tv-sr" role="status">{said}</span>
    </span>
  )
}

const THEME = ['accent', 'accent-text', 'bg', 'fg', 'muted', 'border', 'subtle', 'user-bg', 'error', 'ok', 'radius', 'font', 'heading-font', 'chart-1', 'chart-2', 'chart-3']

/** The panel's colours where the viewer was opened, so the viewer (drawn at the end of the page) looks the same. */
function themeOf(el: Element | null | undefined): CSSProperties {
  if (!el || typeof getComputedStyle !== 'function') return {}
  const s = getComputedStyle(el)
  return Object.fromEntries(THEME.map((k) => [`--tv-${k}`, s.getPropertyValue(`--tv-${k}`).trim()]).filter(([, v]) => v)) as CSSProperties
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])'

export interface FullScreenProps {
  /** Named to screen readers and shown in the viewer's bar. */
  title: string
  onClose: () => void
  /** The Download button in the viewer's bar. */
  downloads?: Download[]
  /** A picture: drawn centred on a plain background, as large as fits. */
  picture?: boolean
  /** Where the viewer was opened from: its colours are used (default: what has focus). */
  from?: Element | null
  children: ReactNode
}

/**
 * The full-screen viewer: a dialog over the whole page with the content as large as fits, still working (a chart's
 * table switch, a drawing's chips). Escape, ✕ or a click beside it closes it; the keyboard stays inside while it is
 * open and goes back where it was after.
 */
export function FullScreen({ title, onClose, downloads, picture, from, children }: FullScreenProps) {
  const labels = useLabels()
  const box = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  const [style] = useState(() => themeOf(from ?? (typeof document !== 'undefined' ? document.activeElement : null)))
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeButton.current?.focus()
    // On the window, before anything else hears it: Escape must not also close the chat sheet behind the viewer,
    // and the sheet's own Tab trap must not pull focus back into it.
    const onKey = (e: KeyboardEvent) => {
      const el = box.current
      if (!el) return
      if (e.key === 'Escape') {
        if ((e.target as Element | null)?.closest?.('[role="menu"]')) return   // the open menu closes first
        e.preventDefault(); e.stopPropagation(); close.current()
      } else if (e.key === 'Tab') {
        e.stopPropagation()
        const all = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((n) => n.offsetParent !== null || n === document.activeElement)
        if (!all.length) { e.preventDefault(); return }
        const first = all[0]!, last = all[all.length - 1]!
        if (!el.contains(document.activeElement)) { e.preventDefault(); first.focus() }
        else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      document.body.style.overflow = overflow
      if (back && typeof back.focus === 'function' && back.isConnected) back.focus()
    }
  }, [])
  if (typeof document === 'undefined') return null
  return createPortal(
    <div className="tv-full-backdrop" onClick={(e) => { if (e.target === e.currentTarget) close.current() }}>
      <div ref={box} className={`tv-panel tv-full${picture ? ' tv-full-is-picture' : ''}`} style={style} role="dialog" aria-modal="true" aria-label={title}>
        <div className="tv-full-bar">
          <span className="tv-full-title">{title}</span>
          {downloads?.length ? <DownloadMenu items={downloads} title={title} /> : null}
          <button ref={closeButton} type="button" className="tv-frame-btn" aria-label={labels.close} title={labels.close} onClick={() => close.current()}>{icons.cross}</button>
        </div>
        <div className="tv-full-body" onClick={picture ? (e) => { if (e.target === e.currentTarget) close.current() } : undefined}>{children}</div>
      </div>
    </div>,
    document.body,
  )
}

export interface ViewFrameProps {
  /** What it shows, for the buttons' names and file names: a view's title, a picture's name. */
  title: string
  /** The content. A function gets `open`, to open the viewer from the content itself (a click on a picture). */
  children: ReactNode | ((open: () => void) => ReactNode)
  /** What the full-screen viewer shows (drawn only while it is open). Omit for no Full screen button. */
  full?: () => ReactNode
  /** What Download offers. A function gets the frame's element (for a picture of what it shows). Empty: no Download. */
  downloads?: Download[] | ((content: () => HTMLElement | null) => Download[])
  /** A picture: the buttons sit on its corner, and the viewer shows it on a plain background. */
  picture?: boolean
  className?: string
}

/**
 * The frame the panel puts around every view and picture in a message: Full screen and Download in its corner,
 * shown on hover or focus, and always on touch screens. Apps can put it around their own screens' content too.
 */
export function ViewFrame({ title, children, full, downloads, picture, className }: ViewFrameProps) {
  const labels = useLabels()
  const [open, setOpen] = useState(false)
  const content = useRef<HTMLDivElement>(null)
  const items = typeof downloads === 'function' ? downloads(() => content.current) : downloads ?? []
  const show = () => setOpen(true)
  return (
    <div ref={content} className={`tv-frame${picture ? ' tv-frame-picture' : ''}${className ? ` ${className}` : ''}`}>
      {typeof children === 'function' ? children(show) : children}
      {full || items.length ? (
        <div className="tv-frame-bar" role="toolbar" aria-label={title} data-teovo-picture="skip">
          {items.length ? <DownloadMenu items={items} title={title} /> : null}
          {full ? <button type="button" className="tv-frame-btn" aria-label={`${labels.fullScreen}: ${title}`} title={labels.fullScreen} onClick={show}>{icons.expand}</button> : null}
        </div>
      ) : null}
      {open && full ? <FullScreen title={title} downloads={items} picture={picture} from={content.current} onClose={() => setOpen(false)}>{full()}</FullScreen> : null}
    </div>
  )
}

// ---------- The built-in views' files ----------

const isObject = (v: unknown): v is Record<string, any> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

const NAMES: Record<string, string> = { table: 'Table', chart: 'Chart', record: 'Record', tiles: 'Key numbers', html: 'Drawing', choices: 'Choices', form: 'Form' }

/** A view's name for its buttons and files: its title, else what it is ("Chart", or the app's view name). */
export function viewTitle(view: Pick<View, 'view' | 'data'>): string {
  const d = view.data as unknown
  if (isObject(d) && typeof d.title === 'string' && d.title.trim()) return d.title.trim()
  return NAMES[view.view] ?? view.view.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
}

/**
 * A chart (or any SVG) as an SVG file that looks as it does on screen: each part's colours and text style written
 * into it, on the panel's background. Only what is drawn is copied, never scripts or links.
 */
export function svgFile(el: SVGSVGElement): Blob {
  const clone = el.cloneNode(true) as SVGSVGElement
  const from = [el, ...Array.from(el.querySelectorAll('*'))]
  const to = [clone, ...Array.from(clone.querySelectorAll('*'))]
  const PROPS = ['fill', 'stroke', 'stroke-width', 'stroke-linejoin', 'stroke-linecap', 'opacity', 'font-family', 'font-size', 'font-weight', 'text-anchor']
  for (let i = 0; i < from.length; i++) {
    const t = to[i]!
    if (typeof getComputedStyle === 'function') {
      const cs = getComputedStyle(from[i]!)
      const css = PROPS.map((p) => [p, cs.getPropertyValue(p)] as const).filter(([, v]) => v).map(([p, v]) => `${p}:${v}`).join(';')
      if (css) t.setAttribute('style', css)
    }
    t.removeAttribute('class')
    for (const a of Array.from(t.attributes)) if (/^on/i.test(a.name) || /href$/i.test(a.name)) t.removeAttribute(a.name)
  }
  const NS = 'http://www.w3.org/2000/svg'
  clone.setAttribute('xmlns', NS)
  const box = el.viewBox?.baseVal
  if (box && box.width) { clone.setAttribute('width', String(box.width * 2)); clone.setAttribute('height', String(box.height * 2)) }
  const bg = (typeof getComputedStyle === 'function' ? getComputedStyle(el).getPropertyValue('--tv-bg').trim() : '') || '#ffffff'
  const back = clone.ownerDocument.createElementNS(NS, 'rect')
  back.setAttribute('x', box?.x ? String(box.x) : '0'); back.setAttribute('y', box?.y ? String(box.y) : '0')
  back.setAttribute('width', '100%'); back.setAttribute('height', '100%'); back.setAttribute('fill', bg)
  clone.insertBefore(back, clone.firstChild)
  return new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}`], { type: 'image/svg+xml' })
}

let printing: HTMLIFrameElement | undefined

/**
 * Open the print window (Save as PDF) on a drawing from an html view. The drawing is checked again, and printed in a
 * hidden frame that runs no script (sandboxed without allow-scripts, and the same content policy as in the chat);
 * allow-same-origin and allow-modals only let this page call its print. False where it can't.
 */
export function printHtml(html: string, title: string): boolean {
  if (typeof document === 'undefined' || !safeMarkup(html)) return false
  printing?.remove()
  const f = document.createElement('iframe')
  f.setAttribute('sandbox', 'allow-same-origin allow-modals')
  f.setAttribute('aria-hidden', 'true')
  f.tabIndex = -1
  f.title = title
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'
  f.addEventListener('load', () => {
    const win = f.contentWindow
    if (!win || typeof win.print !== 'function') return
    win.addEventListener('afterprint', () => { setTimeout(() => { if (printing === f) { f.remove(); printing = undefined } }, 500) })
    win.focus()
    win.print()
  }, { once: true })
  f.srcdoc = htmlDocument(html, {}, title)
  document.body.appendChild(f)
  printing = f
  return true
}

/**
 * What Download offers for a built-in view, by its data: a table's CSV, Copy, PNG and PDF; a chart's PNG, SVG, CSV,
 * Copy and PDF; a record's or tiles' PNG and PDF; a drawing's web page and PDF. Empty for any other view.
 */
export function viewDownloads(view: Pick<View, 'view' | 'data'>, opts: { labels: Labels; formats?: Formats; name?: string; date?: string; content?: () => HTMLElement | null }): Download[] {
  const { labels, formats } = opts
  const d = view.data as unknown
  if (!isObject(d)) return []
  const title = viewTitle(view)
  if (view.view === 'html') {
    if (!safeMarkup(d.html)) return []
    const html = d.html as string
    return [
      { label: labels.html, name: fileName(title, 'html', 'drawing'), file: () => new Blob([htmlDocument(html, {}, title)], { type: 'text/html;charset=utf-8' }) },
      { label: labels.pdf, done: '', run: () => { if (!printHtml(html, title)) throw new Error(labels.cantPrint) } },
    ]
  }
  const sheet = viewSheet(view)
  const picture = viewBlocks(view, formats)
  const page = viewBlocks(view, formats, true)
  const out: Download[] = []
  const png: Download = { label: labels.png, name: fileName(title, 'png', view.view), file: () => blocksPicture(picture, { formats }) }
  if (view.view === 'chart' && picture.length) {
    out.push(png, {
      label: labels.svg, name: fileName(title, 'svg', 'chart'),
      file: () => {
        const el = opts.content?.()?.querySelector<SVGSVGElement>('svg.tv-chart-svg')
        if (!el) throw new Error(labels.failed)
        return svgFile(el)
      },
    })
  }
  if (sheet && sheet.rows.length) {
    out.push(
      { label: labels.csv, name: fileName(title, 'csv', view.view), file: () => new Blob([`﻿${sheetCsv(sheet)}`], { type: 'text/csv;charset=utf-8' }) },
      {
        label: labels.copyTable, done: labels.copied,
        run: async () => {
          if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) throw new Error(labels.cantCopy)
          await navigator.clipboard.writeText(sheetTsv(sheet)).catch(() => { throw new Error(labels.cantCopy) })
        },
      },
    )
  }
  if (view.view !== 'chart' && picture.length) out.push(png)
  if (page.length) {
    out.push({
      label: labels.pdf, done: '',
      run: () => {
        const ok = printBlocks(page, { title: fileName(title, 'pdf', view.view).slice(0, -4), name: opts.name, date: opts.date, formats })
        if (!ok) throw new Error(labels.cantPrint)
      },
    })
  }
  return out
}

/** For an app's own view with no export of its own: a picture of what it shows (not of a drawing in a frame). */
export function pictureOfView(title: string, labels: Labels, content: () => HTMLElement | null, fallback = 'view'): Download {
  return {
    label: labels.asPicture, name: fileName(title, 'png', fallback),
    file: () => {
      const el = content()
      if (!el) throw new Error(labels.failed)
      return elementPicture(el)
    },
  }
}
