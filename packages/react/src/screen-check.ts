// The development check (decision 0007): buttons on the open screen that the server's screens[].actions don't name.
// It reads button labels on the page; nothing is sent anywhere except the screen's path, to ask for its list.

/** A screen and its declared actions, as GET …/screens returns them. */
export interface DeclaredScreen {
  path: string
  title: string
  /** False when the screen has no `actions` list at all. */
  listed: boolean
  actions: { label: string; controls?: string[]; how: 'tool' | 'screen' | 'none' }[]
}

/** Words on buttons that close, cancel or move around rather than do something. */
const PLAIN = new Set(['cancel', 'close', 'back', 'ok', 'okay', 'done', 'no', 'yes', '×', 'x', 'next', 'previous', 'prev', 'more', 'less', 'show all', 'show more', 'show less', 'menu', 'open menu', 'close menu'])

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()

/** The words a control says: its aria-label, or its text. */
function nameOf(el: Element): string {
  const label = el.getAttribute('aria-label')
  if (label?.trim()) return label.trim()
  if (el instanceof HTMLInputElement) return (el.value || el.labels?.[0]?.textContent || '').trim()
  return (el.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** Whether the element is drawn: checkVisibility where the browser has it, else no hidden or display: none above it. */
function shown(el: Element): boolean {
  if (el.closest('[hidden]')) return false
  const check = (el as Element & { checkVisibility?: () => boolean }).checkVisibility
  if (typeof check === 'function') return check.call(el)
  for (let e: Element | null = el; e; e = e.parentElement) {
    if ((e as HTMLElement).hidden || (e as HTMLElement).style?.display === 'none') return false
  }
  return true
}

/**
 * The labels of the buttons and switches under `root` that `screen`'s actions don't name: not inside the chat
 * (.tv-sheet-root), not inside [data-teovo-ignore], drawn, with words, and not plain words like Cancel or Close.
 */
export function undeclaredControls(root: ParentNode, screen: DeclaredScreen): string[] {
  const known = new Set(screen.actions.flatMap((a) => [a.label, ...(a.controls ?? [])]).map(norm))
  return labelsOf(root, known, false)
}

/**
 * The labels to report for the screen map (decision 0008): the screen's buttons and switches as above, but not those
 * inside table rows or list items, which belong to one record ("Call Riya"), nor tabs, which pick a view of the screen. The server drops anything else that looks
 * like data. At most 40.
 */
export function screenControls(root: ParentNode): string[] {
  return labelsOf(root, new Set(), true).slice(0, 40)
}

function labelsOf(root: ParentNode, known: ReadonlySet<string>, skipRows: boolean): string[] {
  const out = new Set<string>()
  for (const el of Array.from(root.querySelectorAll('button, [role="button"], [role="switch"], input[type="submit"], input[type="button"]'))) {
    if (el.closest('.tv-sheet-root, .tv-panel, .tv-header, [data-teovo-ignore]')) continue
    if (skipRows && el.closest('tr, li, [role="row"], [role="listitem"], [role="option"], [role="gridcell"], [role="tab"], [role="tablist"]')) continue
    if (!shown(el)) continue
    const name = nameOf(el)
    if (!name || name.length > 60 || PLAIN.has(norm(name)) || known.has(norm(name))) continue
    out.add(name)
  }
  return [...out]
}

/** The console warning for a screen, or null when there is nothing to say. */
export function screenWarning(screen: DeclaredScreen, undeclared: string[]): string | null {
  const open = screen.actions.filter((a) => a.how === 'none').map((a) => a.label)
  const lines: string[] = []
  if (undeclared.length) {
    lines.push(`${screen.title} (${screen.path}) has buttons the assistant doesn't know about: ${undeclared.map((u) => `"${u}"`).join(', ')}.` +
      ` List each in this screen's actions on the server (screens[].actions), with the tool that does it or onScreen: true,` +
      ` so the assistant can do it or point to it. Mark controls that do nothing worth listing with data-teovo-ignore.`)
  }
  if (open.length) lines.push(`${screen.title} (${screen.path}) lists actions with neither a tool nor onScreen: ${open.map((u) => `"${u}"`).join(', ')}. See npx teovo coverage.`)
  return lines.length ? `Teovo screen check: ${lines.join(' ')}` : null
}
