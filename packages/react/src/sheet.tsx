import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ChatColumns } from './columns.js'
import { AssistantHeader } from './header.js'
import { SPARKLE } from './icons.js'
import { useOptionalAssistant } from './provider.js'

export { SPARKLE } from './icons.js'

/** The app's look, as CSS variables on the panel. Anything left out keeps the default in styles.css. */
export interface Theme {
  /** The accent colour: links, focus rings, chart lines and, unless `accentFill` is set, filled buttons. A colour, not a gradient. */
  accent?: string
  accentText?: string
  /**
   * What fills the send button, the open button, Confirm and other primary buttons. Any CSS background, so a gradient
   * works (e.g. 'linear-gradient(135deg, #0ea5e9, #6366f1)'). Default: `accent`.
   */
  accentFill?: string
  /** The panel's background. A colour with some transparency, together with `blur`, gives a frosted-glass window. */
  background?: string
  text?: string
  muted?: string
  border?: string
  /** Quiet fills: hover backgrounds, code, notices. Default a light grey (a dark one in dark mode). */
  subtle?: string
  userBubble?: string
  /** Colours for errors, done or confirmed states, and warnings. */
  error?: string
  success?: string
  warning?: string
  radius?: string
  font?: string
  /** Font for the header title, the welcome text and report titles. Default: `font`. */
  headingFont?: string
  /** Shadow under the sheet window and the open button, as a CSS box-shadow. Default soft built-in shadows. */
  shadow?: string
  /** Blur what is behind the sheet (or a standalone panel), as a CSS length such as '20px'. Default none. */
  blur?: string
  /** Force light or dark; default follows the device. */
  mode?: 'light' | 'dark'
}

const VARS: Record<Exclude<keyof Theme, 'mode'>, string> = {
  accent: '--tv-accent', accentText: '--tv-accent-text', accentFill: '--tv-accent-fill', background: '--tv-bg', text: '--tv-fg',
  muted: '--tv-muted', border: '--tv-border', subtle: '--tv-subtle', userBubble: '--tv-user-bg', error: '--tv-error',
  success: '--tv-ok', warning: '--tv-warn', radius: '--tv-radius', font: '--tv-font', headingFont: '--tv-heading-font',
  shadow: '--tv-shadow', blur: '--tv-blur',
}

export function themeStyle(theme: Theme | undefined): CSSProperties {
  const style: Record<string, string> = {}
  for (const [k, v] of Object.entries(theme ?? {})) if (k !== 'mode' && v) style[VARS[k as keyof typeof VARS]] = v
  return style as CSSProperties
}

export interface AssistantSheetProps {
  children: ReactNode
  theme?: Theme
  /** The open button's text. Default "Ask <name>" with the name from the server's config, else "Ask". */
  label?: string
  /** The open button's icon. Default an AI sparkle; null for none. */
  icon?: ReactNode
  /** The header's title. Default: the assistant's name from the server's config, else "Assistant". */
  header?: ReactNode
  /** Keyboard shortcut to open and close, with Ctrl (Windows, Linux) or ⌘ (Mac). Default 'k'; null for none. */
  shortcut?: string | null
  /**
   * Control it from the app. Left out, the chat starts open where it sits beside the page (wide screens) and closed
   * where it would cover the page; the provider's `defaultOpen={false}` keeps it closed until asked for.
   */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /**
   * Whether the open sheet covers the app. 'phone' (default): on phones it is a bottom sheet over a dimmed page; on
   * wider screens it is a panel docked on the right, with no backdrop, and the user can keep using the page beside it.
   * true: always over a dimmed page, with the keyboard kept inside. false: always docked.
   *
   * While docked, <html> gets data-tv-sheet="docked" and the CSS variable --tv-sheet-width, so the app can make room:
   * html[data-tv-sheet="docked"] .app { margin-right: var(--tv-sheet-width) }
   */
  modal?: boolean | 'phone'
  /**
   * How it opens when it doesn't cover the app (wide screens, unless modal is true). 'panel' (default): docked on the
   * right, full height; the page can make room for it. 'floating': a full-height window held off the screen's edges
   * with rounded corners, over the page's right side, with the page still usable around it. While floating, <html>
   * gets data-tv-sheet="floating". 'full': it fills the screen, with earlier chats in a column on the left and the
   * conversation in a centred column (as AssistantPage); <html> gets data-tv-sheet="full". When it opens by itself at
   * the start, 'full' keeps it closed, since it would cover the page.
   */
  layout?: 'panel' | 'floating' | 'full'
  /** A switch in the header between the docked panel and the floating window; the person's pick is remembered. Default true. */
  layoutSwitch?: boolean
  /**
   * A button in the header that makes the chat fill the screen and back (wide screens, not when modal). Escape leaves
   * full screen, and a button in the chat that opens a screen goes back to the docked or floating chat, so the person
   * sees that screen. Not remembered: the chat opens docked or floating next time. Default true.
   */
  fullScreen?: boolean
  /** A History button in the header for earlier conversations (needs AssistantProvider). Default true. */
  history?: boolean
  /**
   * Extra room under the open button, as CSS, e.g. '5.5rem' to sit above the app's bottom navigation bar (the phone's
   * safe area is added on top). For only some screen widths, set the CSS variable --tv-open-offset in the app's own
   * media query instead, e.g. @media (max-width: 767px) { :root { --tv-open-offset: 5.5rem } }. Default none.
   */
  buttonOffset?: string
  /**
   * Which edge the sheet docks to, floats beside and puts its open button on, on wide screens. Default 'right'.
   * While open beside the page, <html> also gets data-tv-sheet-side, so the app can make room on that side:
   * html[data-tv-sheet="docked"][data-tv-sheet-side="left"] .app { margin-left: var(--tv-sheet-width) }
   */
  side?: 'left' | 'right'
  /** Width of the docked panel and the floating window on wide screens, as CSS. Default SHEET_WIDTH (440px). */
  width?: string
}

const LAYOUT_KEY = 'teovo:layout'
const savedLayout = (): 'panel' | 'floating' | null => {
  try { const v = localStorage.getItem(LAYOUT_KEY); return v === 'panel' || v === 'floating' ? v : null } catch { return null }
}

const PHONE = '(max-width: 640px)'
/** Docked panel width on wide screens. */
export const SHEET_WIDTH = '440px'

function usePhone() {
  const query = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(PHONE) : null
  const [phone, setPhone] = useState(query?.matches ?? false)
  useEffect(() => {
    if (!query) return
    const on = () => setPhone(query.matches)
    query.addEventListener('change', on)
    return () => query.removeEventListener('change', on)
  }, [query])
  return phone
}

/**
 * A button that opens the panel: docked on the right on wide screens (the page stays usable beside it), a bottom
 * sheet on phones. On wide screens it starts open (the provider's `defaultOpen={false}` turns that off). Escape closes
 * it, and focus goes back to the button.
 */
export function AssistantSheet(props: AssistantSheetProps) {
  const ctx = useOptionalAssistant()
  const name = ctx?.policy.name
  const label = props.label ?? (name ? `Ask ${name}` : 'Ask')
  const phone = usePhone()
  const modal = props.modal === undefined || props.modal === 'phone' ? phone : props.modal
  // Without a provider it keeps its own state, with the same start: open beside the page, closed over it.
  const [own, setOwn] = useState<{ open: boolean; byDefault: boolean }>({ open: true, byDefault: true })
  const state = ctx ? { open: ctx.open, byDefault: ctx.openByDefault } : own
  // Full screen: the app's layout to start with, then the person's button. Never on a phone (or when modal).
  const [fullPicked, setFullPicked] = useState(props.layout === 'full')
  const full = fullPicked && !modal
  // Over the page: a phone's bottom sheet, a modal sheet, or full screen.
  const covers = modal || full
  // Open only because nothing said otherwise: shown beside the page, never over it.
  const byDefault = props.open === undefined && state.byDefault
  // The app's own control first, then the provider's (so a button anywhere can open it), then its own.
  const open = props.open ?? (state.open && !(state.byDefault && covers))
  const button = useRef<HTMLButtonElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const set = (v: boolean) => { setOwn({ open: v, byDefault: false }); ctx?.setOpen(v); props.onOpenChange?.(v) }
  const latest = useRef(set)
  latest.current = set
  // The person's own pick, so it counts as opened by them: a chat opened by itself never covers the page.
  const goFull = (v: boolean) => { setFullPicked(v); if (v && byDefault) set(true) }

  useEffect(() => {
    const key = props.shortcut === undefined ? 'k' : props.shortcut
    const onKey = (e: KeyboardEvent) => {
      if (key && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === key) { e.preventDefault(); latest.current(!open) }
      else if (e.key === 'Escape' && open && full) setFullPicked(false)
      else if (e.key === 'Escape' && open) latest.current(false)
      else if (e.key === 'Tab' && open && covers && sheet.current) {
        // Keep the keyboard inside the open sheet (it is a modal dialog): Tab from the last control goes to the first.
        const all = Array.from(sheet.current.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'))
          .filter((el) => el.offsetParent !== null || el === document.activeElement)
        if (!all.length) return
        const first = all[0]!, last = all[all.length - 1]!
        if (!sheet.current.contains(document.activeElement)) { e.preventDefault(); first.focus() }
        else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, covers, full, props.shortcut])

  // The person's pick of docked or floating, when the switch is on; else the app's.
  const [picked, setPicked] = useState(savedLayout)
  const switchable = props.layoutSwitch !== false
  const layout = (switchable ? picked : null) ?? (props.layout === 'full' ? null : props.layout) ?? 'panel'
  const pick = (l: 'panel' | 'floating') => { setPicked(l); try { localStorage.setItem(LAYOUT_KEY, l) } catch { /* not remembered */ } }

  // Tell the provider when the chat covers the page, so opening a screen from it closes it (or, full screen, goes back
  // to the chat beside the page).
  const setCovering = ctx?.setCovering
  useEffect(() => { setCovering?.(open && full ? () => setFullPicked(false) : open && modal) }, [setCovering, open, modal, full])
  // The column of earlier chats replaces the history view, so full screen starts on the conversation.
  const setView = ctx?.setView
  const view = ctx?.view
  useEffect(() => { if (full && view === 'history' && typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 900px)').matches) setView?.('chat') }, [full, view, setView])

  // Docked: tell the page, so it can make room for the panel instead of sitting under it.
  const floating = layout === 'floating'
  const side = props.side ?? 'right'
  const width = props.width ?? SHEET_WIDTH
  const beside = open && !modal ? (full ? 'full' : floating ? 'floating' : 'docked') : null
  useEffect(() => {
    if (!beside || typeof document === 'undefined') return
    const html = document.documentElement
    html.dataset.tvSheet = beside
    html.dataset.tvSheetSide = side
    if (beside === 'docked') html.style.setProperty('--tv-sheet-width', width)
    return () => { delete html.dataset.tvSheet; delete html.dataset.tvSheetSide; html.style.removeProperty('--tv-sheet-width') }
  }, [beside, side, width])

  const wasOpen = useRef(open)
  useEffect(() => {
    // The message box first, so the user can type at once; else the first control. Not when it opened by itself at the
    // start: the person is on the page, and the keyboard stays there.
    if (open && byDefault) { /* leave focus where it is */ }
    else if (open) (sheet.current?.querySelector<HTMLElement>('textarea') ?? sheet.current?.querySelector<HTMLElement>('input, button'))?.focus()
    else if (wasOpen.current) button.current?.focus()
    wasOpen.current = open
  }, [open])

  // Going full screen and back draws the chat again: the keyboard goes back to the message box, not to the page.
  const wasFull = useRef(full)
  useEffect(() => {
    if (wasFull.current !== full && open) sheet.current?.querySelector<HTMLElement>('textarea')?.focus()
    wasFull.current = full
  }, [full, open])

  return (
    <div className="tv-sheet-root" data-theme={props.theme?.mode} data-side={side} data-tv-blur={props.theme?.blur ? '' : undefined} style={themeStyle(props.theme)}>
      {/* Hidden while the chat is open: the header's × closes it, and the button would otherwise sit under (or, with an
          app's own styles, over) the panel's corner and stay in the Tab order. The same element comes back on close. */}
      <button ref={button} type="button" className="tv-sheet-open" hidden={open} style={props.buttonOffset ? { '--tv-open-offset': props.buttonOffset } as CSSProperties : undefined} aria-expanded={open} aria-controls="tv-sheet" onClick={() => set(!open)}>
        {props.icon === undefined ? SPARKLE : props.icon}
        {label}
      </button>
      {open ? (
        <>
          {modal ? <div className="tv-sheet-backdrop" onClick={() => set(false)} /> : null}
          <div ref={sheet} id="tv-sheet" className={modal ? 'tv-sheet' : full ? 'tv-sheet tv-sheet-full' : floating ? 'tv-sheet tv-sheet-floating' : 'tv-sheet tv-sheet-docked'} role="dialog" aria-modal={covers} aria-label={name ?? 'Assistant'}
            style={modal || full ? undefined : floating ? (props.width ? { '--tv-float-width': width } as CSSProperties : undefined) : { width: `min(${width}, 100vw)` }}>
            {ctx && full ? (
              <ChatColumns header={{ title: props.header, history: props.history, onClose: () => set(false), full: true, onFull: goFull }}>{props.children}</ChatColumns>
            ) : ctx ? (
              <AssistantHeader className="tv-sheet-header" title={props.header} history={props.history} onClose={() => set(false)}
                {...(switchable && !modal ? { layout, onLayout: pick } : {})}
                {...(props.fullScreen !== false && !modal ? { full: false, onFull: goFull } : {})} />
            ) : (
              <div className="tv-sheet-header tv-header">
                <div className="tv-header-title">{props.header ?? props.label ?? 'Assistant'}</div>
                <button type="button" className="tv-header-btn tv-sheet-close" aria-label="Close assistant" onClick={() => set(false)}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                </button>
              </div>
            )}
            {full && ctx ? null : <div className="tv-sheet-body">{props.children}</div>}
          </div>
        </>
      ) : null}
    </div>
  )
}
