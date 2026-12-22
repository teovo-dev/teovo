import { Fragment, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { MemoryList } from './memory.js'
import { ReportView } from './report.js'
import { acceptFor, readFile, typeOf, useRecorder, useVoice, type PendingFile } from './input.js'
import { Markdown } from './markdown.js'
import { SPARKLE } from './icons.js'
import { themeStyle, type Theme } from './sheet.js'
import { ThreadList } from './threads.js'
import { useAssistant } from './provider.js'
import { isAppPath } from './paths.js'
import { joinCarriedOn } from './carried.js'
import { store } from './storage.js'
import type { Action, AllowanceItem, Card, CardDecision, Formats, Page, Sources, Step, TeovoMessage, View } from './types.js'
import { defaultViews, formatValue, isCurrent, type CellFormat, type ViewComponent, type ViewEntry } from './views.js'
import { blocksPicture, elementPicture, fileName, replyBlocks, shareFile, sharesFiles, viewBlocks } from './share.js'
import { extensionOf, pictureOfView, ViewFrame, viewDownloads, viewTitle, type Download } from './frame.js'
import { useLabels } from './labels.js'
import { safeMarkup } from './html.js'

/** What `formatText` is told about the text it rewrites. */
export interface TextInfo {
  role: 'assistant' | 'user'
  /** The reply is still arriving: this is the text so far. */
  streaming: boolean
  messageId: string
}

export interface AssistantPanelProps {
  /** Shown before the first message. */
  welcome?: ReactNode
  placeholder?: string
  /** Draw the reply text yourself. Default: Teovo's small, HTML-free Markdown for replies, plain text for the user's own. */
  renderText?: (text: string) => ReactNode
  /**
   * Rewrite a message's text before it is drawn, copied or read aloud, keeping Teovo's own Markdown and link rules
   * (unlike `renderText`, which replaces them). Called on every update while a reply streams, with the whole text so
   * far: `streaming` is true until it ends, so a half-written piece at the end can be held back. Must be quick and
   * pure. For example `formatText={(t, m) => m.role === 'assistant' ? stripHtml(t, m) : t}` turns HTML a model wrote
   * into its reply by mistake into Markdown. Default: the text as it is.
   */
  formatText?: (text: string, info: TextInfo) => string
  /** Colours, radius and font as CSS variables; see styles.css. */
  theme?: Theme
  /** Draw a card yourself. `decide` sends Confirm, Skip or Undo to the server (or the provider's onCard). */
  renderCard?: (card: Card, decide: (d: CardDecision) => void, state: CardState) => ReactNode
  /** Friendly names for tools while they run, e.g. { get_sales: 'Looking at sales' }. */
  stepLabels?: Record<string, string>
  /**
   * Draw views yourself, by view name: replaces the built-in choices, table, record and form, or adds the app's own.
   * A component, or `{ draw, expand, export }` to also say what its frame offers (see ViewEntry): an app's view gets
   * Full screen and, without `export`, a Download of a picture of what it shows.
   */
  views?: Record<string, ViewComponent | ViewEntry>
  /**
   * Let the user attach pictures, and documents when the server takes them. Turn it on only when the server has
   * `attachments` set. `accept` defaults to the server's types. Default off.
   */
  attach?: boolean | { accept?: string; maxFiles?: number }
  /** Show a microphone button where the browser can turn speech into text. Default true. */
  voice?: boolean
  /** Language for speech, e.g. 'hi-IN'. Default: the browser's. */
  voiceLang?: string
  /**
   * Turn speech into text with the app's own service instead of the browser's: the microphone button records, and
   * the recording is passed here. Return the text to put in the message box; throw to show an error.
   */
  transcribe?: (audio: Blob) => Promise<string>
  /** Draw a button the assistant offered yourself (e.g. a real link, so phones open WhatsApp without a popup block). Return null or undefined to leave it to Teovo. */
  renderAction?: (action: Action) => ReactNode
  /** Show suggestion chips above the input. Default true (they only appear when the server has some). */
  showSuggestions?: boolean
  /** A Read aloud button under each reply, spoken by the browser's own voice in the tenant's language. Default true (shown where the browser can speak). */
  readAloud?: boolean
  /**
   * Taking a reply out of the chat: a Share button under each reply (the reply as a picture: the phone's share sheet,
   * so WhatsApp, or a download on a desktop), and a Download button on each view and picture: a picture as its file,
   * a table as CSV (or copied), a chart as PNG, SVG or CSV, a drawing as a web page, any of them as a PDF (the
   * browser's own Save as PDF). All made in the browser from what the reply shows. Default true.
   */
  share?: boolean
  /**
   * A Full screen button on each view and picture in a message (not on choices and forms), opening it in a viewer
   * over the whole page where it still works. Default true.
   */
  expand?: boolean
  /**
   * A menu beside the message box for the ways of answering the server offers this person (its `modes`, e.g. Quick
   * and Thorough). Shown only when there are two or more. The pick is remembered in this browser. Default true.
   */
  modes?: boolean
  /**
   * The line above the message box that says which page the assistant sees, e.g. "On Orders · filter: unpaid".
   * Default on, whenever the app reports a page with useAssistantContext. Pass false to hide it, or a function to word it.
   */
  pageLabel?: false | ((page: Page) => ReactNode)
  /** A quiet line above the message box when little of the allowance is left ("8 messages left today"). Default true. */
  showAllowance?: boolean
  /**
   * What the assistant did for a reply: each look-up, change and button, with its time. Shown live while it works,
   * then folded into "▸ 2 steps" above the reply. 'open' keeps it unfolded; false hides it. Default true.
   */
  showSteps?: boolean | 'open'
  /** Inside each step, what it asked for and what came back (the raw data under its own arrow). Default true. */
  stepDetails?: boolean
  /** A small "Powered by Teovo" link at the bottom of the chat. Default true; false hides it. */
  poweredBy?: boolean
  /** Show the earlier conversations here when the header's History is pressed. Default true. */
  history?: boolean
  className?: string
}

export type CardState = {
  status: 'open' | 'busy' | 'confirmed' | 'skipped' | 'undone' | 'expired' | 'waiting'; reversible?: boolean; error?: string
  /** After confirming: what applying it said ("Sale #12 saved"), and where to see it. */
  note?: string; link?: { label: string; to: string }
}

/** A ready-made chat panel. Unstyled apart from `tv-` class names; import '@teovo/react/styles.css' for defaults. */
export function AssistantPanel(props: AssistantPanelProps) {
  const { chat, stop: stopReply, newChat, suggestions, clearSuggestions, page, policy, noticeAccepted, acceptNotice, allowance, words, view, setView, reportId, memoryWaiting, joinReply, reconnecting, leaveOutPage, transcribe: transcribeAudio, threadId, keyFor, userKey, mode, setMode } = useAssistant()
  const [text, setText] = useState('')
  const busy = chat.status === 'submitted' || chat.status === 'streaming'
  // Unsent words are kept per conversation (in this tab), so switching chats or reloading doesn't lose them.
  // Kept under the signed-in person (the provider's userKey), so the next person on the device doesn't see them.
  const draftKey = keyFor(`teovo-draft:${threadId ?? 'new'}`)
  const draftFor = useRef(draftKey)
  useEffect(() => {
    // A new chat just got its id: what is being typed belongs to it, so it carries over.
    const fromNew = draftFor.current === keyFor('teovo-draft:new') && threadId
    draftFor.current = draftKey
    let saved: string | null = null
    try { saved = sessionStorage.getItem(draftKey) } catch { /* no storage: nothing kept */ }
    setText((now) => saved ?? (fromNew ? now : ''))
  }, [draftKey])   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    try { if (text) sessionStorage.setItem(draftFor.current, text); else sessionStorage.removeItem(draftFor.current) } catch { /* fine without */ }
  }, [text])
  // A message written while a reply is still coming: it waits, and goes as soon as the reply ends.
  const [queued, setQueued] = useState<string | null>(null)
  const log = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)   // at the bottom: keep following new text
  const lastTop = useRef(0)     // where the messages were scrolled to, to tell a scroll up from a scroll down
  const [away, setAway] = useState(false)   // scrolled well up: offer a way back down
  // Text selected in a reply: a button to ask about it, placed over the selection.
  const [quote, setQuote] = useState<{ text: string; top: number; left: number } | null>(null)
  function pickQuote() {
    const sel = window.getSelection?.()
    const el = log.current
    const text = sel?.toString().replace(/\s+/g, ' ').trim() ?? ''
    if (!sel || !el || !text || sel.rangeCount === 0) { setQuote(null); return }
    const node = sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement
    if (!node?.closest('.tv-assistant') || !el.contains(node)) { setQuote(null); return }
    const r = sel.getRangeAt(0).getBoundingClientRect(), box0 = el.getBoundingClientRect()
    setQuote({ text: text.slice(0, 300), top: r.top - box0.top + el.scrollTop - 36, left: Math.max(4, Math.min(r.left - box0.left, box0.width - 130)) })
  }
  const count = chat.messages.length
  const lastUser = chat.messages.map((m) => m.role).lastIndexOf('user')
  useEffect(() => { pinned.current = true }, [lastUser])   // the user just sent something: follow the reply
  useLayoutEffect(() => {
    const el = log.current
    if (el && pinned.current) { el.scrollTop = el.scrollHeight; lastTop.current = el.scrollTop }
  })
  // Any scroll up stops the following, however small: this runs on every render, so a slow scroll that was still
  // "near the bottom" was put back each time. Coming back down near the bottom starts it again.
  function scrolled(el: HTMLElement) {
    const below = el.scrollHeight - el.scrollTop - el.clientHeight
    if (below <= 1) pinned.current = true
    else if (el.scrollTop < lastTop.current) pinned.current = false
    else if (el.scrollTop > lastTop.current) pinned.current = below < 40
    lastTop.current = el.scrollTop
    setAway(below > 200)
  }
  // The empty box shows the screen's example questions in turn; Tab takes the one showing.
  const examples = suggestions.examples ?? []
  // Data checks and habits first, the ones this person taps most at the front (counted in this browser).
  const tapsKey = keyFor(TAPS)
  const [taps, setTaps] = useState<Record<string, number>>(() => readTaps(tapsKey))
  useEffect(() => setTaps(readTaps(tapsKey)), [tapsKey])
  const nudges = [...(suggestions.nudges ?? [])].map((n, i) => ({ n, i })).sort((a, b) => (taps[b.n.id] ?? 0) - (taps[a.n.id] ?? 0) || a.i - b.i).map(({ n }) => n).slice(0, 3)
  const tapped = (id: string) => setTaps((t) => { const next = { ...t, [id]: (t[id] ?? 0) + 1 }; writeTaps(tapsKey, next); return next })
  const [exampleAt, setExampleAt] = useState(0)
  useEffect(() => {
    setExampleAt(0)
    if (examples.length < 2) return
    const t = setInterval(() => setExampleAt((i) => (i + 1) % examples.length), 3500)
    return () => clearInterval(t)
  }, [examples.join('|')])   // eslint-disable-line react-hooks/exhaustive-deps
  // Only an example question can be taken with Tab. The screen's placeholder is a plain prompt ("Ask about stock"),
  // so it shows as the box's placeholder and Tab leaves it alone.
  const hint = examples.length ? examples[exampleAt % examples.length] : undefined
  // What this person wrote, for ↑ and completions. With a userKey it is kept on this device under them; without one,
  // for this browser tab only, since another person may sign in next.
  const phrasesAt = userKey ? 'local' as const : 'session' as const
  const phrasesKey = keyFor('teovo-phrases')
  const [phrases, setPhrases] = useState<string[]>(() => readPhrases(phrasesAt, phrasesKey))
  useEffect(() => setPhrases(readPhrases(phrasesAt, phrasesKey)), [phrasesAt, phrasesKey])
  const completion = complete(text, words, phrases)
  const [files, setFiles] = useState<PendingFile[]>([])
  const [stopped, setStopped] = useState<Set<string>>(() => new Set())
  function stop() {
    const last = chat.messages.at(-1)
    if (last?.role === 'assistant') setStopped((s) => new Set(s).add(last.id))
    stopReply()
  }
  const [fileError, setFileError] = useState<string>()
  const [dropping, setDropping] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {   // grow with the text, up to the CSS max-height
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [text])
  const attach = props.attach && policy.pictures ? (props.attach === true ? {} : props.attach) : null
  const pictureOnly = !(policy.attachTypes ?? []).some((t) => !t.startsWith('image/'))
  const low = props.showAllowance === false ? null : allowanceNote(allowance)
  const addSaid = (said: string) => setText((t) => (t ? `${t} ${said}` : said))
  const browserVoice = useVoice(addSaid, props.voiceLang)
  // The server writes recordings down when its voice is set up (same English text as the app's VoiceButtons);
  // else the app's own transcribe; else the browser's speech recognition.
  const serverVoice = policy.voice ? transcribeAudio : undefined
  const recorder = props.transcribe ?? serverVoice
  const recorded = useRecorder(addSaid, recorder)
  const voice = recorder ? recorded : { ...browserVoice, working: false }

  function ask(t: string) {
    if ((!t.trim() && !files.length) || (policy.notice && !noticeAccepted)) return
    if (busy) {
      if (!t.trim()) return
      setText('')
      // Added to the reply being written (the server's default); else it waits and goes when the reply ends.
      const words = t.trim()
      const pics = files.map((f) => ({ type: 'file' as const, mediaType: f.mediaType, filename: f.name, url: f.url }))
      void (policy.midReply === 'queue' ? Promise.resolve(false) : joinReply(words, pics.map(({ type: _, ...f }) => f))).then((joined) => {
        if (joined) { setFiles([]); return }
        setQueued((q) => (q ? `${q}\n${words}` : words))
      })
      return
    }
    // Remember what this person writes, so it can be completed next time (on this device only).
    const said = t.trim()
    if (said.length >= 6 && said.length <= 80) {
      const next = [said, ...phrases.filter((p) => p !== said)].slice(0, 40)
      setPhrases(next)
      store.set(phrasesAt, phrasesKey, JSON.stringify(next))
    }
    setText('')
    clearSuggestions()
    const parts = files.map((f) => ({ type: 'file' as const, mediaType: f.mediaType, filename: f.name, url: f.url }))
    setFiles([])
    const metadata = { at: new Date().toISOString() }
    void chat.sendMessage(parts.length ? { text: t.trim(), files: parts, metadata } : { text: t.trim(), metadata })
  }
  function send(e: FormEvent) {
    e.preventDefault()
    ask(text)
  }
  useEffect(() => {
    if (busy || !queued) return
    const next = queued
    setQueued(null)
    ask(next)
  }, [busy, queued])   // eslint-disable-line react-hooks/exhaustive-deps
  /** The last thing this person asked here (↑ in an empty box brings it back to change and send again). */
  const lastAsked = () => {
    const mine = [...chat.messages].reverse().find((m) => m.role === 'user')
    return mine?.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join(' ').trim() || phrases[0] || ''
  }
  async function pick(list: FileList | null) {
    if (!list || !attach) return
    setFileError(undefined)
    const max = attach.maxFiles ?? 4
    // Pasted and dropped files skip the picker's accept list, so the same types are checked here (a GIF goes as a PNG).
    const types = policy.attachTypes ?? ['image/jpeg', 'image/png', 'image/webp']
    const takes = (f: File) => types.includes(typeOf(f)) || (typeOf(f) === 'image/gif' && types.includes('image/png'))
    const refused = Array.from(list).find((f) => !takes(f))
    if (refused) setFileError(`“${refused.name || 'That file'}” isn’t a type this assistant reads.`)
    const chosen = Array.from(list).filter(takes).slice(0, Math.max(0, max - files.length))
    if (!chosen.length) return
    try {
      const read = await Promise.all(chosen.map(readFile))
      setFiles((f) => [...f, ...read])
    } catch (e) { setFileError(e instanceof Error ? e.message : String(e)) }
    if (picker.current) picker.current.value = ''
  }

  if (view === 'report' && reportId) {
    return (
      <section className={`tv-panel tv-panel-history ${props.className ?? ''}`} aria-label="Report" data-theme={props.theme?.mode} data-tv-blur={props.theme?.blur ? '' : undefined} style={themeStyle(props.theme)}>
        <ReportView id={reportId} />
      </section>
    )
  }
  if (view === 'memory') {
    return (
      <section className={`tv-panel tv-panel-history ${props.className ?? ''}`} aria-label="What I remember" data-theme={props.theme?.mode} data-tv-blur={props.theme?.blur ? '' : undefined} style={themeStyle(props.theme)}>
        <MemoryList locale={policy.locale} />
      </section>
    )
  }
  if (view === 'history' && props.history !== false) {
    return (
      <section className={`tv-panel tv-panel-history ${props.className ?? ''}`} aria-label="Earlier chats" data-theme={props.theme?.mode} data-tv-blur={props.theme?.blur ? '' : undefined} style={themeStyle(props.theme)}>
        <ThreadList locale={policy.locale} onOpen={() => setView('chat')} />
      </section>
    )
  }

  return (
    <section className={`tv-panel ${props.className ?? ''}`} aria-label="Assistant" data-theme={props.theme?.mode} data-tv-blur={props.theme?.blur ? '' : undefined} style={themeStyle(props.theme)}>
      <div ref={log} className="tv-messages" role="log" aria-live="polite" data-count={count}
        onScroll={(e) => scrolled(e.currentTarget)}
        onMouseUp={pickQuote} onKeyUp={pickQuote} onTouchEnd={() => setTimeout(pickQuote, 50)}>
        {chat.messages.length === 0 && props.welcome ? <div className="tv-welcome">{props.welcome}</div> : null}
        {chat.messages.map((m, i) => {
          const day = dayOf(m.metadata?.at, policy.locale)
          const before = i > 0 ? dayOf(chat.messages[i - 1]!.metadata?.at, policy.locale) : undefined
          return (
            <Fragment key={m.id}>
              {day && day !== before ? <div className="tv-day" role="separator" aria-label={day}><span>{day}</span></div> : null}
              <Message message={joinCarriedOn(m)} ask={ask} stopped={stopped.has(m.id) || m.metadata?.stopped === true}
                last={i === chat.messages.length - 1} busy={busy} {...props} />
            </Fragment>
          )
        })}
        {busy && !showsSomething(chat.messages.at(-1)) ? <div className="tv-thinking" role="status" aria-label="Thinking"><span /><span /><span /></div> : null}
        {reconnecting ? <div className="tv-reconnecting" role="status">Connection lost. Reconnecting…</div>
          : chat.error ? <div className="tv-error" role="alert">{errorText(chat.error)}</div> : null}
        {quote ? (
          <button type="button" className="tv-quote" style={{ top: quote.top, left: quote.left }}
            onMouseDown={(e) => e.preventDefault()} onClick={() => {
              setText((t) => `${t ? `${t} ` : ''}“${quote.text}” `)
              setQuote(null); window.getSelection()?.removeAllRanges(); box.current?.focus()
            }}>Ask about this</button>
        ) : null}
        {away ? (
          <div className="tv-jump-dock">
            <button type="button" className="tv-jump" aria-label="Jump to latest" title="Jump to latest"
              onClick={() => { const el = log.current; if (el) { pinned.current = true; el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }) } }}>{icons.down2}</button>
          </div>
        ) : null}
      </div>
      {props.showSuggestions !== false && !busy && (suggestions.suggestions.length || nudges.length) && !(policy.notice && !noticeAccepted) ? (
        <div className="tv-chips" role="group" aria-label="Suggestions">
          {nudges.map((n) => (
            <button key={n.id} type="button" className="tv-chip tv-chip-nudge" data-from={n.from} title={n.from === 'habit' ? 'You ask this often' : n.ask}
              onClick={() => { tapped(n.id); ask(n.ask) }}>{n.label}</button>
          ))}
          {suggestions.suggestions.filter((s) => !nudges.some((n) => n.ask.toLowerCase() === s.toLowerCase() || n.label.toLowerCase() === s.toLowerCase()))
            .slice(0, Math.max(0, 4 - nudges.length)).map((s) => suggestions.fill?.includes(s)
              ? <button key={s} type="button" className="tv-chip tv-chip-fill" title="Puts it in the box to read and send" onClick={() => { setText(s); box.current?.focus() }}>{s}</button>
              : <button key={s} type="button" className="tv-chip" onClick={() => ask(s)}>{s}</button>)}
        </div>
      ) : null}
      {files.length ? (
        <ul className="tv-pending" aria-label="Attached">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`}>
              {f.mediaType.startsWith('image/') ? <img src={f.url} alt={f.name} /> : <span className="tv-doc" title={f.name}>{icons.doc}<span>{f.name}</span></span>}
              <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles((all) => all.filter((_, j) => j !== i))}>×</button>
            </li>
          ))}
        </ul>
      ) : null}
      {memoryWaiting && !busy ? (
        <div className="tv-memory-nudge" role="status">
          <span>I noticed {memoryWaiting === 1 ? 'something' : `${memoryWaiting} things`} worth remembering.</span>
          <button type="button" className="tv-btn" onClick={() => setView('memory')}>Review</button>
        </div>
      ) : null}
      {fileError || voice.error ? <div className="tv-error" role="alert">{fileError ?? voice.error}</div> : null}
      {policy.notice && !noticeAccepted ? (
        <div className="tv-notice" role="region" aria-label="About this assistant">
          <p>{policy.notice}</p>
          <button type="button" className="tv-btn tv-btn-primary" onClick={acceptNotice}>I understand</button>
        </div>
      ) : null}
      {low ? <div className="tv-allowance" role="status">{low}</div> : null}
      <form className={`tv-input${dropping ? ' tv-dropping' : ''}`} onSubmit={send} aria-disabled={Boolean(policy.notice && !noticeAccepted)}
        // Files dragged onto the message box are attached like picked ones.
        onDragOver={(e) => { if (attach && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true) } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false) }}
        onDrop={(e) => { if (!attach || !e.dataTransfer.files.length) return; e.preventDefault(); setDropping(false); void pick(e.dataTransfer.files) }}>
        {page && props.pageLabel !== false && (page.title || page.path) ? (
          <div className="tv-page" title="The assistant sees this page and answers about it">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18" />
            </svg>
            <span>{props.pageLabel ? props.pageLabel(page) : pageText(page)}</span>
            <button type="button" className="tv-page-off" aria-label="Don’t use this screen" title="Don’t tell the assistant about this screen" onClick={leaveOutPage}>×</button>
          </div>
        ) : null}
        {completion ? (
          <button type="button" className="tv-complete" onClick={() => { setText(completion.full); box.current?.focus() }}
            aria-label={`Complete: ${completion.word}`} title="Tab">
            <kbd aria-hidden="true">Tab ↹</kbd> {completion.word}
          </button>
        ) : null}
        {queued ? (
          <div className="tv-queued" role="status">
            <span className="tv-queued-label">Sends when this reply ends</span>
            <span className="tv-queued-text">{queued}</span>
            <button type="button" className="tv-icon tv-icon-sm" aria-label="Don't send it" title="Don't send it" onClick={() => { setText(queued); setQueued(null) }}>{icons.cross}</button>
          </div>
        ) : null}
        <div className="tv-composer">
          <textarea
            ref={box}
            // A pasted picture or file (a screenshot) is attached; pasted words go in the box as usual.
            onPaste={(e) => { if (attach && e.clipboardData.files.length) { e.preventDefault(); void pick(e.clipboardData.files) } }}
            aria-label="Message"
            value={text}
            placeholder={hint ? `${hint}  (Tab)` : (suggestions.placeholder ?? props.placeholder ?? 'Ask anything')}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Tab' && !text && hint) { e.preventDefault(); setText(hint) }   // take the example question, like autocomplete
              else if (e.key === 'Tab' && completion) { e.preventDefault(); setText(completion.full) }
              else if (e.key === 'ArrowUp' && !text && !e.shiftKey && lastAsked()) { e.preventDefault(); setText(lastAsked()) }
              else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) send(e)
            }}
            rows={1}
          />
          <div className="tv-composer-bar">
            {attach ? (
              <>
                <input ref={picker} type="file" hidden multiple accept={attach.accept ?? acceptFor(policy.attachTypes ?? ['image/jpeg', 'image/png', 'image/webp'])} aria-label={pictureOnly ? 'Attach pictures' : 'Attach files'}
                  onChange={(e) => void pick(e.target.files)} />
                <button type="button" className="tv-icon tv-attach" aria-label={pictureOnly ? 'Attach a picture' : 'Attach a file'} title={pictureOnly ? 'Attach a picture' : 'Attach a picture or document'} onClick={() => picker.current?.click()}>{icons.attach}</button>
              </>
            ) : null}
            {props.voice !== false && voice.supported && !busy ? (
              <button type="button" className="tv-icon tv-mic" aria-pressed={voice.listening} disabled={voice.working}
                aria-label={voice.working ? 'Writing down what you said' : voice.listening ? 'Stop listening' : 'Speak'}
                title={voice.working ? 'Writing down what you said…' : voice.listening ? 'Stop listening' : 'Speak'} onClick={() => void voice.toggle()}>
                {voice.listening ? icons.stop : icons.mic}
              </button>
            ) : null}
            {props.modes !== false && (policy.modes?.length ?? 0) > 1 ? (
              <select className="tv-mode" aria-label="How to answer" value={mode ?? ''} onChange={(e) => setMode(e.target.value)}
                title={policy.modes!.find((m) => m.name === mode)?.description ?? 'How to answer'}>
                {policy.modes!.map((m) => <option key={m.name} value={m.name} title={m.description}>{m.label}</option>)}
              </select>
            ) : null}
            {chat.messages.length > 0 && !busy ? (
              <button type="button" className="tv-icon tv-new" aria-label="New chat" title="Start a new chat" onClick={newChat}>{icons.plus}<span aria-hidden="true">New chat</span></button>
            ) : null}
            {busy && text.trim()
              ? (policy.midReply === 'queue'
                ? <button type="submit" className="tv-send" aria-label="Send after this reply" title="Send when this reply ends (Enter)">{icons.send}</button>
                : <button type="submit" className="tv-send" aria-label="Add to this reply" title="Add to the reply being written (Enter)">{icons.send}</button>)
              : busy
                ? <button type="button" className="tv-send tv-stop" aria-label="Stop" title="Stop" onClick={stop}>{icons.stop}</button>
                : <button type="submit" className="tv-send" aria-label="Send" title="Send (Enter)" disabled={!text.trim() && !files.length}>{icons.send}</button>}
          </div>
        </div>
      </form>
      {props.poweredBy === false ? null : (
        <div className="tv-powered">Powered by <a href="https://github.com/teovo-dev/teovo" target="_blank" rel="noopener noreferrer">Teovo</a></div>
      )}
    </section>
  )
}

function Message({ message, ask, stopped, last, busy, ...props }: { message: TeovoMessage; ask: (t: string) => void; stopped?: boolean; last: boolean; busy: boolean } & AssistantPanelProps) {
  const { runAction, submitForm, chat, policy, threadId, openReport } = useAssistant()
  const labels = useLabels()
  const [editing, setEditing] = useState<string | null>(null)
  const ownText = message.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('\n')
  if (editing !== null) {
    return (
      <form className="tv-message tv-user tv-editing" onSubmit={(e) => { e.preventDefault(); if (editing.trim()) { setEditing(null); void chat.sendMessage({ text: editing.trim(), messageId: message.id }) } }}>
        <textarea aria-label="Edit your message" value={editing} autoFocus onFocus={(e) => e.currentTarget.select()} rows={Math.min(6, editing.split('\n').length + 1)}
          onChange={(e) => setEditing(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setEditing(null) }} />
        <div className="tv-edit-buttons">
          <button type="button" className="tv-btn" onClick={() => setEditing(null)}>Cancel</button>
          <button type="submit" className="tv-btn tv-btn-primary" disabled={!editing.trim()}>Send again</button>
        </div>
        <p className="tv-edit-note">The replies after it are replaced.</p>
      </form>
    )
  }
  const steps = message.parts.filter((p) => p.type === 'data-step')
  const running = steps.filter((p) => (p.data as Step).state === 'running')
  // A reply the app started (a schedule, a heartbeat): its message is the app's, labelled, and can't be edited.
  const fromApp = message.role === 'user' && message.metadata?.from === 'app'
  const canEdit = !busy && message.role === 'user' && !!ownText && !fromApp
  // Inside the row of buttons, so it takes no line of its own (an invisible line left a gap under every message).
  const time = message.metadata?.at ? <time className="tv-time" dateTime={message.metadata.at}>{timeOf(message.metadata.at, policy.locale)}</time> : null
  return (
    <div className={`tv-message tv-${message.role}${fromApp ? ' tv-from-app' : ''}`} data-role={message.role}>
      {fromApp ? <div className="tv-from-app-label">{message.metadata?.label ?? 'From the app'}</div> : null}
      {message.role === 'assistant' && props.showSteps !== false
        ? <StepsList message={message} live={busy && last} open={props.showSteps === 'open'} labels={props.stepLabels} details={props.stepDetails !== false} />
        : null}
      {/* Buttons go under the reply: the model offers them before it writes its last sentence. */}
      {message.parts.map((p, i) => [p, i] as const).sort(([a], [b]) => Number(a.type === 'data-action') - Number(b.type === 'data-action')).map(([p, i]) => {
        if (p.type === 'text') {
          const shown = props.formatText ? props.formatText(p.text, { role: message.role === 'user' ? 'user' : 'assistant', streaming: busy && last, messageId: message.id }) : p.text
          if (!shown) return null
          const drawn = props.renderText ? props.renderText(shown) : message.role === 'assistant' ? <Markdown text={shown} links={{ hosts: policy.linkHosts ?? [], outside: message.metadata?.outside === true }} /> : shown
          return <div key={i} className="tv-text">{drawn}</div>
        }
        if (p.type === 'file') {
          if (!p.mediaType.startsWith('image/')) return <StoredDocument key={i} url={p.url} name={p.filename ?? 'Document'} />
          const pic = { alt: p.filename ?? 'Picture', name: p.filename, mediaType: p.mediaType, expand: props.expand !== false, share: props.share !== false }
          return p.url.startsWith('teovo-file:')
            ? <StoredPicture key={i} id={p.url.slice('teovo-file:'.length)} {...pic} />
            : <Picture key={i} src={p.url} {...pic} />
        }
        if (p.type === 'data-card') return <CardView key={p.id ?? i} card={p.data as Card} formats={message.metadata?.formats} {...props} />
        if (p.type === 'data-report') {
          const r = p.data as { id: string; title: string; version: number; sections: number }
          return (
            <button key={p.id ?? i} type="button" className="tv-report-card" onClick={() => openReport(r.id)} aria-label={`Open report: ${r.title}`}>
              <span className="tv-report-card-icon" aria-hidden="true">{icons.doc}</span>
              <span className="tv-report-card-text"><span className="tv-report-card-title">{r.title}</span>
                <span className="tv-report-card-meta">Report{r.version > 1 ? ` · version ${r.version}` : ''} · {r.sections} {r.sections === 1 ? 'section' : 'sections'}</span></span>
              <span className="tv-report-card-open">Open</span>
            </button>
          )
        }
        if (p.type === 'data-view') {
          const v = p.data as View
          const entry = props.views?.[v.view]
          const own = typeof entry === 'object' && entry !== null ? entry : undefined
          const Draw = (typeof entry === 'function' ? entry : own?.draw) ?? defaultViews[v.view]
          if (!Draw) return null
          const id = p.id ?? String(i)
          const formats = message.metadata?.formats
          const canExpand = props.expand !== false && (own?.expand ?? !UNFRAMED.has(v.view))
          const canSave = props.share !== false && own?.export !== false && (Boolean(own?.export) || !UNFRAMED.has(v.view))
          const draw = (data: unknown) => {
            const shown = { part: { ...v, data, id, ...(message.metadata?.outside === true ? { outside: true } : {}) }, current: isCurrent(chat.messages, message.id), ask, formats,
              submit: (values: Record<string, unknown>) => submitForm(message.id, id, values) }
            const view = <Draw {...shown} />
            if (!canExpand && !canSave) return view
            // While the reply is still being written its views have no buttons yet (their data may still change).
            const writing = busy && last
            const title = viewTitle({ view: v.view, data })
            // A drawing that can't be shown has nothing to open or save.
            const drawable = v.view !== 'html' || safeMarkup((data as { html?: unknown } | null)?.html)
            const downloads = (content: () => HTMLElement | null): Download[] => {
              if (!canSave || writing || !drawable) return []
              if (own?.export) return own.export(data)
              if (v.view in defaultViews) return viewDownloads({ view: v.view, data }, { labels, formats, name: policy.name, date: formatValue(message.metadata?.at ?? new Date().toISOString(), 'date', formats), content })
              return [pictureOfView(title, labels, content, v.view)]
            }
            return (
              <ViewFrame title={title} downloads={downloads} full={canExpand && !writing && drawable ? () => <Draw {...shown} expanded /> : undefined}>{view}</ViewFrame>
            )
          }
          const every = policy.liveViews?.[v.view]
          return every && threadId && p.id ? <LiveView key={id} threadId={threadId} viewId={id} data={v.data} seconds={every} draw={draw} /> : <Fragment key={id}>{draw(v.data)}</Fragment>
        }
        if (p.type === 'data-sources') {
          // Only paths inside the app: the server checks them too, but the panel doesn't rely on it.
          const links = ((p.data as Sources).links ?? []).filter((l) => isAppPath(l?.to))
          if (!links.length) return null
          return (
            <div key={p.id ?? i} className="tv-sources">
              <span>From:</span>
              {links.map((l) => (
                <button key={l.to} type="button" className="tv-source" onClick={() => runAction({ label: l.label, action: 'navigate', args: { to: l.to } })}>{l.label}</button>
              ))}
            </div>
          )
        }
        if (p.type === 'data-action') {
          const a = p.data as Action
          if (a.action === 'navigate' && !isAppPath(a.args?.to)) return null
          // The app draws the buttons it wants to (e.g. a real WhatsApp link); Teovo draws the rest.
          const own = props.renderAction?.(a)
          if (own !== undefined && own !== null) return <span key={p.id ?? i} className="tv-action-own">{own}</span>
          return <button key={p.id ?? i} type="button" className="tv-action" onClick={() => runAction(a)}>{a.label}</button>
        }
        return null
      })}
      {props.showSteps === false ? running.map((p) => {
        const { name, label } = p.data as Step
        return <div key={p.id} className="tv-step">{props.stepLabels?.[name] ?? label ?? `Using ${name.replace(/_/g, ' ')}`}…</div>
      }) : null}
      {stopped ? (
        <div className="tv-stopped">Stopped{last && !busy ? <button type="button" className="tv-btn tv-continue" onClick={() => ask('Continue where you stopped.')}>Continue</button> : null}</div>
      ) : null}
      {message.role === 'user' && (time || canEdit) ? (
        <div className="tv-msg-actions">
          {time}
          {canEdit ? <button type="button" className="tv-icon tv-icon-sm" aria-label="Edit and send again" onClick={() => setEditing(ownText)}>{icons.edit}</button> : null}
        </div>
      ) : null}
      {!(busy && last) && message.role === 'assistant' ? <ReplyActions message={message} last={last} text={props.formatText ? props.formatText(ownText, { role: 'assistant', streaming: false, messageId: message.id }) : ownText} time={time} readAloud={props.readAloud !== false} share={props.share !== false} /> : null}
    </div>
  )
}

interface StepView { id: string; name: string; label?: string; kind?: Step['kind']; state: 'running' | 'done'; ms?: number; error?: string; input?: unknown; output?: unknown; thinking?: string }

/** What the assistant did for one reply, from its step parts, its tool parts (input and result) and its thinking. */
function stepsOf(message: TeovoMessage): StepView[] {
  const tools = new Map<string, { input?: unknown; output?: unknown; errorText?: string }>()
  for (const p of message.parts) {
    if (p.type.startsWith('tool-') && 'toolCallId' in p) {
      const t = p as unknown as { toolCallId: string; input?: unknown; output?: unknown; errorText?: string }
      tools.set(t.toolCallId, t)
    }
  }
  const out: StepView[] = []
  const thinking = message.parts.filter((p) => p.type === 'reasoning').map((p) => (p as { text: string }).text).join('\n').trim()
  if (thinking) out.push({ id: 'thinking', name: 'thinking', state: 'done', thinking })
  for (const p of message.parts) {
    if (p.type !== 'data-step') continue
    const st = p.data as Step
    const t = tools.get(p.id ?? '')
    out.push({ id: p.id ?? st.name, name: st.name, ...(st.label ? { label: st.label } : {}), kind: st.kind, state: st.state, ms: st.ms, error: st.error ?? t?.errorText, input: t?.input, output: t?.output })
  }
  return out
}

const plain = (key: string) => key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase()
const brief = (v: unknown): string => (v === true ? 'yes' : v === false ? 'no' : v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v))
const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`)

/** "3 items", "1 record", or the first words of a text result. */
function foundText(v: unknown): string {
  if (Array.isArray(v)) return `${v.length} ${v.length === 1 ? 'item' : 'items'}`
  if (v && typeof v === 'object') return `1 record (${Object.keys(v).slice(0, 4).map(plain).join(', ')}${Object.keys(v).length > 4 ? ', …' : ''})`
  if (typeof v === 'string') return v.length > 80 ? `${v.slice(0, 80)}…` : v
  return brief(v)
}

function StepsList({ message, live, open, labels, details }: { message: TeovoMessage; live: boolean; open: boolean; labels?: Record<string, string>; details: boolean }) {
  const steps = stepsOf(message)
  const [shown, setShown] = useState(open)
  if (!steps.length) return null
  const label = (s: StepView) => s.name === 'thinking' ? 'Thought it through'
    : labels?.[s.name] ?? s.label ?? (s.kind === 'propose' ? `Prepared a change (${plain(s.name)})` : s.kind === 'action' ? `Offered a button (${plain(s.name)})` : `Looked up ${plain(s.name)}`)
  const failed = steps.filter((s) => s.error).length
  const list = (
    <ol className="tv-steps-list">
      {steps.map((s) => (
        <li key={s.id} className="tv-steps-item" data-state={s.error ? 'failed' : s.state}>
          <StepRow step={s} label={label(s)} details={details} />
        </li>
      ))}
    </ol>
  )
  // While the reply is being written: the steps as they happen, unfolded (tools are quick; the model's thinking
  // between them is not, so they stay open until the whole reply is done).
  if (live) return <div className="tv-steps tv-steps-live" aria-live="polite">{list}</div>
  return (
    <div className="tv-steps">
      <button type="button" className="tv-steps-toggle" aria-expanded={shown} onClick={() => setShown(!shown)}>
        <span className="tv-chevron" aria-hidden="true">{icons.chevron}</span>
        <span className="tv-steps-mark" aria-hidden="true">{SPARKLE}</span>
        {steps.length} {steps.length === 1 ? 'step' : 'steps'}{failed ? ` · ${failed} failed` : ''}
      </button>
      {shown ? list : null}
    </div>
  )
}

function StepRow({ step, label, details }: { step: StepView; label: string; details: boolean }) {
  const [open, setOpen] = useState(false)
  const hasMore = details && (step.thinking || step.input !== undefined || step.output !== undefined || step.error)
  const head = (
    <>
      <span className="tv-step-icon" aria-hidden="true">{step.state === 'running' ? <span className="tv-spin" /> : step.error ? icons.cross : icons.check}</span>
      <span className="tv-step-label">{label}{step.state === 'running' ? '…' : ''}</span>
      {step.ms !== undefined ? <span className="tv-step-time">{seconds(step.ms)}</span> : null}
    </>
  )
  if (!hasMore) return <div className="tv-step-head">{head}</div>
  const inputs = step.input && typeof step.input === 'object' && !Array.isArray(step.input) ? Object.entries(step.input as Record<string, unknown>) : []
  return (
    <>
      <button type="button" className="tv-step-head tv-step-more" aria-expanded={open} onClick={() => setOpen(!open)}>
        {head}<span className="tv-chevron" aria-hidden="true">{icons.chevron}</span>
      </button>
      {open ? (
        <div className="tv-step-detail">
          {step.thinking ? <p className="tv-step-thinking">{step.thinking}</p> : null}
          {step.error ? <p className="tv-error">{step.error}</p> : null}
          {step.input !== undefined && !step.thinking ? (
            <div><span className="tv-step-key">Asked for</span> {inputs.length ? inputs.map(([k, v]) => `${plain(k)}: ${brief(v)}`).join(' · ') : 'everything'}</div>
          ) : null}
          {step.output !== undefined && step.kind !== 'propose' && step.kind !== 'action' ? (
            <>
              <div><span className="tv-step-key">Found</span> {foundText(step.output)}</div>
              <details className="tv-step-raw"><summary>Data</summary><pre>{JSON.stringify(step.output, null, 2).slice(0, 4000)}</pre></details>
            </>
          ) : null}
          {step.kind === 'propose' ? <div><span className="tv-step-key">Result</span> a card to confirm (nothing changed yet)</div> : null}
          {step.kind === 'action' ? <div><span className="tv-step-key">Result</span> a button under the reply</div> : null}
        </div>
      ) : null}
    </>
  )
}

/** Under a finished reply: copy it, rate it, and (the latest one) ask for it again. */
function ReplyActions({ message, last, text, time, readAloud, share }: { message: TeovoMessage; last: boolean; text: string; time?: ReactNode; readAloud: boolean; share: boolean }) {
  const { chat, rate, policy } = useAssistant()
  // The reply as a picture: handed to the phone's share sheet (WhatsApp), or saved where there is none.
  const [shared, setShared] = useState(false)
  const [picturing, setPicturing] = useState(false)
  const canPicture = share && (Boolean(text.trim()) || message.parts.some((p) => p.type === 'data-view' && viewBlocks(p.data as View, undefined).length > 0))
  const toSheet = sharesFiles()
  async function picture(from: HTMLElement) {
    setPicturing(true)
    setError(undefined)
    try {
      const formats = message.metadata?.formats
      const at = message.metadata?.at ?? new Date().toISOString()
      const date = formatValue(at, 'date', formats)
      // The reply exactly as the chat shows it; where the browser can't copy it, the reply drawn from its pieces.
      const shown = from.closest<HTMLElement>('.tv-message')
      const blob = await (shown ? elementPicture(shown, { name: policy.name, date }) : Promise.reject(new Error('not shown')))
        .catch(() => blocksPicture(replyBlocks(message), { name: policy.name, date, formats }))
      const did = await shareFile(blob, fileName(`${policy.name ?? 'reply'} ${date}`, 'png', 'reply'))
      if (did !== 'cancelled') { setShared(true); setTimeout(() => setShared(false), 1500) }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setPicturing(false) }
  }
  const [speaking, setSpeaking] = useState(false)
  const canSpeak = readAloud && Boolean(text) && typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined'
  useEffect(() => () => { if (speakingNow === message.id) { clearTimeout(speakWatch); window.speechSynthesis?.cancel(); speakingNow = undefined } }, [message.id])
  function speak() {
    const synth = window.speechSynthesis
    clearTimeout(speakWatch)
    if (speaking) { synth.cancel(); speakingNow = undefined; setSpeaking(false); return }
    setError(undefined)
    // One reply at a time. Chrome drops an utterance spoken straight after cancel() without a sound, so cancel only
    // when something is playing, and then speak a moment later. Otherwise speak at once: Safari on a phone reads only
    // inside the tap itself. resume(): Chrome can be left paused, and then reads nothing.
    const busyVoice = synth.speaking || synth.pending
    if (busyVoice) synth.cancel()
    synth.resume?.()
    const lang = message.metadata?.formats?.locale ?? navigator.language
    const stopped = () => { clearTimeout(speakWatch); if (speakingNow === message.id) speakingNow = undefined; setSpeaking(false) }
    // `own`: in the tenant's language with a voice for it. If the browser never starts that (a voice that is listed
    // but not on the device), once more in the browser's default voice; if that never starts either, say so. A
    // browser whose speech is stuck reports nothing: without this the button stayed on Stop reading for good.
    const say = (own: boolean) => {
      const u = new SpeechSynthesisUtterance(spoken(text))
      if (own) {
        u.lang = lang
        const voice = synth.getVoices().find((v) => v.lang === lang) ?? synth.getVoices().find((v) => v.lang.split('-')[0] === lang.split('-')[0])
        if (voice) u.voice = voice
      }
      let started = false
      const mine = () => speakingNow === message.id && speakingUtterance === u
      u.onstart = () => { started = true; clearTimeout(speakWatch) }
      u.onend = () => { if (mine()) stopped() }
      u.onerror = (e) => {
        if (!mine()) return
        stopped()
        // Stopped on purpose (ours, or another reply read instead) is not a failure.
        const why = (e as { error?: string } | undefined)?.error
        if (why && why !== 'canceled' && why !== 'interrupted') setError(CANT_SPEAK)
      }
      speakingUtterance = u   // held here: Chrome drops an utterance nothing refers to, and then never ends it
      synth.speak(u)
      speakWatch = setTimeout(() => {
        if (started || !mine()) return
        synth.cancel()
        if (own) say(false)
        else { stopped(); setError(CANT_SPEAK) }
      }, SPEAK_START_MS)
    }
    speakingNow = message.id
    setSpeaking(true)
    if (busyVoice) speakWatch = setTimeout(() => { if (speakingNow === message.id) say(true) }, 120)
    else say(true)
  }
  const [copied, setCopied] = useState(false)
  const [rating, setRating] = useState<'up' | 'down' | null>(null)
  const [error, setError] = useState<string>()
  const runId = message.metadata?.runId
  // After a thumbs down: a few reasons to tap, or their own words; sent with the rating, for the run viewer and dashboard.
  const [asking, setAsking] = useState(false)
  const [why, setWhy] = useState('')
  const [thanked, setThanked] = useState(false)
  async function give(v: 'up' | 'down') {
    if (!runId) return
    const next = rating === v ? null : v
    const before = rating
    setRating(next)
    setError(undefined)
    setAsking(next === 'down')
    setThanked(false)
    try { await rate(runId, next) } catch (e) { setRating(before); setAsking(false); setError(e instanceof Error ? e.message : String(e)) }
  }
  async function tell(reason: string) {
    if (!runId || !reason.trim()) return
    try { await rate(runId, 'down', reason); setAsking(false); setWhy(''); setThanked(true) } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }
  return (
    <div className="tv-msg-actions">
      {text ? (
        <button type="button" className="tv-icon tv-icon-sm" aria-label={copied ? 'Copied' : 'Copy'}
          onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }) }}>
          {copied ? icons.check : icons.copy}
        </button>
      ) : null}
      {canSpeak ? (
        <button type="button" className="tv-icon tv-icon-sm" aria-label={speaking ? 'Stop reading' : 'Read aloud'}
          aria-pressed={speaking} onClick={speak}>{speaking ? icons.mute : icons.speak}</button>
      ) : null}
      {canPicture ? (
        <button type="button" className="tv-icon tv-icon-sm" disabled={picturing} aria-label={shared ? (toSheet ? 'Shared' : 'Saved') : toSheet ? 'Share as a picture' : 'Save as a picture'}
          onClick={(e) => void picture(e.currentTarget)}>
          {shared ? icons.check : toSheet ? icons.share : icons.save}
        </button>
      ) : null}
      {runId ? (
        <>
          <button type="button" className="tv-icon tv-icon-sm" aria-label="Good answer" aria-pressed={rating === 'up'} onClick={() => void give('up')}>{icons.up}</button>
          <button type="button" className="tv-icon tv-icon-sm" aria-label="Bad answer" aria-pressed={rating === 'down'} onClick={() => void give('down')}>{icons.down}</button>
        </>
      ) : null}
      {last ? <button type="button" className="tv-icon tv-icon-sm" aria-label="Try again" onClick={() => void chat.regenerate()}>{icons.again}</button> : null}
      {last && message.metadata?.earlier?.length ? <Versions message={message} onError={setError} /> : null}
      {time}
      {thanked ? <span className="tv-why-thanks" role="status">Thanks, noted.</span> : null}
      {error ? <span className="tv-error" role="alert">{error}</span> : null}
      {asking ? (
        <form className="tv-why" aria-label="What was wrong?" onSubmit={(e) => { e.preventDefault(); void tell(why) }}>
          <span className="tv-why-title">What was wrong?</span>
          <div className="tv-why-reasons">
            {WHY.map((r) => <button key={r} type="button" className="tv-chip" onClick={() => void tell(r)}>{r}</button>)}
          </div>
          <div className="tv-why-own">
            <input value={why} onChange={(e) => setWhy(e.target.value.slice(0, 500))} placeholder="Or say what was wrong" aria-label="What was wrong" />
            <button type="submit" className="tv-btn" aria-label="Send reason" disabled={!why.trim()}>Send</button>
            <button type="button" className="tv-icon tv-icon-sm" aria-label="Close" onClick={() => setAsking(false)}>{icons.cross}</button>
          </div>
        </form>
      ) : null}
    </div>
  )
}

/** Views with no frame: what they hold is a question or a form to fill in, with nothing to look at larger or keep. */
const UNFRAMED = new Set(['choices', 'form'])

const WHY = ['Wrong numbers', 'Didn’t answer my question', 'Too long', 'Didn’t do what I asked']

/** "Today", "Yesterday" or the date, for the line between days. */
function dayOf(iso: string | undefined, locale?: string): string | undefined {
  if (!iso) return undefined
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return undefined
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const ago = Math.round((start(new Date()) - start(d)) / 86_400_000)
  if (ago === 0) return 'Today'
  if (ago === 1) return 'Yesterday'
  try { return new Intl.DateTimeFormat(locale, { weekday: ago < 7 ? 'long' : undefined, day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) }).format(d) } catch { return d.toDateString() }
}
const timeOf = (iso: string, locale?: string) => { try { return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(new Date(iso)) } catch { return '' } }

/** ‹ 2/3 › on the last reply when Try again kept earlier versions: switch which one the conversation goes on from. */
function Versions({ message, onError }: { message: TeovoMessage; onError: (e: string) => void }) {
  const { chat, request, threadId } = useAssistant()
  const count = (message.metadata?.earlier?.length ?? 0) + 1
  const at = message.metadata?.version ?? count - 1   // the newest is current until another is chosen
  const [busy, setBusy] = useState(false)
  async function go(index: number) {
    if (index < 0 || index >= count || busy || !threadId) return
    setBusy(true)
    try {
      const res = await request(`/threads/${threadId}/messages/${encodeURIComponent(message.id)}/version`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ index }) })
      const body = (await res.json().catch(() => ({}))) as { message?: TeovoMessage; error?: string }
      if (!res.ok || !body.message) throw new Error(body.error ?? 'Could not switch.')
      chat.setMessages(chat.messages.map((m) => (m.id === message.id ? { ...m, parts: body.message!.parts, metadata: body.message!.metadata as TeovoMessage['metadata'] } : m)))
    } catch (e) { onError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  return (
    <span className="tv-versions" role="group" aria-label="Versions of this reply">
      <button type="button" className="tv-icon tv-icon-sm" aria-label="Earlier version" disabled={busy || at === 0} onClick={() => void go(at - 1)}>‹</button>
      <span className="tv-versions-at">{at + 1}/{count}</span>
      <button type="button" className="tv-icon tv-icon-sm" aria-label="Later version" disabled={busy || at === count - 1} onClick={() => void go(at + 1)}>›</button>
    </span>
  )
}

/** The reply now being read aloud (one at a time across the panel). */
let speakingNow: string | undefined
/** Its utterance, and the timer that waits for the browser to start it. */
let speakingUtterance: unknown
let speakWatch: ReturnType<typeof setTimeout> | undefined
/** How long the browser gets to start reading before it counts as not reading. */
const SPEAK_START_MS = 4000
const CANT_SPEAK = 'This browser didn’t start reading. Check that its sound is on; if it stays quiet, close the browser fully and open it again.'

/** A reply as it should sound: no markdown marks, tables read row by row, links by their words. */
export function spoken(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*\|?\s*:?-{2,}.*$/gm, '')
    .replace(/\|/g, ', ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[*_`~]+/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '. ').replace(/(\.\s*){2,}/g, '. ').replace(/,\s*\./g, '.')
    .trim()
}

const TAPS = 'teovo-nudge-taps'
function readTaps(key: string): Record<string, number> {
  try { const v = JSON.parse(store.get('local', key) ?? '{}') as unknown; return v && typeof v === 'object' ? v as Record<string, number> : {} } catch { return {} }
}
function writeTaps(key: string, t: Record<string, number>) {
  // Keep the 50 most tapped, so the list never grows without end.
  store.set('local', key, JSON.stringify(Object.fromEntries(Object.entries(t).sort((a, b) => b[1] - a[1]).slice(0, 50))))
}
function readPhrases(where: 'local' | 'session', key: string): string[] {
  // Older panels kept everyone's phrases together in localStorage: that list belongs to no one, so it goes.
  store.set('local', 'teovo-phrases', null)
  try { const v = JSON.parse(store.get(where, key) ?? '[]') as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [] } catch { return [] }
}

const FINAL = { confirmed: 'confirmed', skipped: 'skipped', undone: 'undone', expired: 'expired', waiting_for_approval: 'waiting' } as const
const AFTER = { confirm: 'confirmed', skip: 'skipped', undo: 'undone' } as const

/**
 * A live view (its server view has `refresh`): read again every few seconds while the tab is on screen, and when it
 * comes back, so a status shown earlier stays current. A failed read keeps what is shown.
 */
function LiveView({ threadId, viewId, data, seconds, draw }: { threadId: string; viewId: string; data: unknown; seconds: number; draw: (data: unknown) => ReactNode }) {
  const { request } = useAssistant()
  const [now, setNow] = useState(data)
  useEffect(() => { setNow(data) }, [data])
  useEffect(() => {
    let live = true
    const read = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      request(`/threads/${threadId}/views/${encodeURIComponent(viewId)}/refresh`, { method: 'POST' })
        .then(async (res) => { if (res.ok && live) setNow(((await res.json()) as { data: unknown }).data) }).catch(() => {})
    }
    const t = setInterval(read, seconds * 1000)
    const back = () => { if (document.visibilityState === 'visible') read() }
    document.addEventListener('visibilitychange', back)
    return () => { live = false; clearInterval(t); document.removeEventListener('visibilitychange', back) }
  }, [threadId, viewId, seconds, request])
  return <>{draw(now)}</>
}

/** A document in the conversation: its name, and a download of the kept file (only its sender can fetch it). */
function StoredDocument({ url, name }: { url: string; name: string }) {
  const { request } = useAssistant()
  const [gone, setGone] = useState(false)
  async function download() {
    const res = url.startsWith('teovo-file:') ? await request(`/files/${encodeURIComponent(url.slice('teovo-file:'.length))}`).catch(() => null) : null
    if (url.startsWith('teovo-file:') && !res?.ok) { setGone(true); return }
    const href = res ? URL.createObjectURL(await res.blob()) : url
    const a = document.createElement('a')
    a.href = href
    a.download = name
    a.click()
    if (res) setTimeout(() => URL.revokeObjectURL(href), 1000)
  }
  if (gone) return <div className="tv-doc tv-attachment-gone">{icons.doc}<span>{name} (no longer kept)</span></div>
  return <button type="button" className="tv-doc tv-doc-open" title={`Download ${name}`} aria-label={`Download ${name}`} onClick={() => void download()}>{icons.doc}<span>{name}</span></button>
}

interface PictureProps { alt: string; name?: string; mediaType: string; expand: boolean; share: boolean }

/** A picture in a message, in its frame: a click opens it full screen; Download saves its file (a phone shares it). */
function Picture({ src, alt, name, mediaType, expand, share }: { src: string } & PictureProps) {
  const labels = useLabels()
  const img = <img className="tv-attachment" src={src} alt={alt} />
  if (!expand && !share) return img
  const file = name && /\.[a-z0-9]{2,5}$/i.test(name) ? name : fileName(name ?? alt, extensionOf(mediaType), 'picture')
  const downloads: Download[] = share ? [{
    label: labels.picture, name: file, share: true,
    file: async () => { const res = await fetch(src); if (!res.ok) throw new Error(labels.failed); return res.blob() },
  }] : []
  return (
    <ViewFrame title={alt} picture downloads={downloads} full={expand ? () => <img className="tv-full-picture" src={src} alt={alt} /> : undefined}>
      {(open) => expand ? <button type="button" className="tv-attachment-open" aria-label={`Open ${alt}`} onClick={open}>{img}</button> : img}
    </ViewFrame>
  )
}

/**
 * A picture kept in the server's file store. Fetched with the provider's headers (so header-based sign-in works,
 * which a plain <img src> can't do) and shown from a local blob URL.
 */
function StoredPicture({ id, ...pic }: { id: string } & PictureProps) {
  const { request } = useAssistant()
  const [src, setSrc] = useState<string>()
  const [gone, setGone] = useState(false)
  useEffect(() => {
    let url: string | undefined
    let live = true
    request(`/files/${encodeURIComponent(id)}`).then(async (res) => {
      if (!res.ok) { if (live) setGone(true); return }
      url = URL.createObjectURL(await res.blob())
      if (live) setSrc(url)
    }).catch(() => { if (live) setGone(true) })
    return () => { live = false; if (url) URL.revokeObjectURL(url) }
  }, [id, request])
  if (gone) return <div className="tv-attachment tv-attachment-gone">{pic.alt} (no longer kept)</div>
  if (!src) return <div className="tv-attachment tv-attachment-loading" aria-label={`Loading ${pic.alt}`} />
  return <Picture src={src} {...pic} />
}

function CardView({ card, renderCard, formats }: { card: Card; formats?: Formats } & AssistantPanelProps) {
  const { decideCard, runAction } = useAssistant()
  // A low-risk card arrives already applied, with what applying it said.
  const [state, setState] = useState<CardState>({ status: FINAL[card.status as keyof typeof FINAL] ?? 'open', reversible: card.reversible, ...(card.note ? { note: card.note } : {}), ...(isAppPath(card.link?.to) ? { link: card.link! } : {}) })

  async function decide(d: CardDecision) {
    const allowed = d === 'undo' ? state.status === 'confirmed' && state.reversible : state.status === 'open'
    if (!allowed) return
    const before = state
    setState({ ...state, status: 'busy', error: undefined })
    try {
      const now = await decideCard(card, d)
      setState({ status: now.status === 'waiting_for_approval' ? 'waiting' : AFTER[d], reversible: now.reversible, ...(d === 'confirm' && now.note ? { note: now.note } : {}), ...(d === 'confirm' && isAppPath(now.link?.to) ? { link: now.link! } : {}) })
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      setState({ ...before, error })
    }
  }

  if (renderCard) return <>{renderCard(card, (d) => void decide(d), state)}</>
  const fields: NonNullable<Card['fields']> = card.fields ?? [...new Set([...Object.keys(card.after ?? {}), ...Object.keys(card.before ?? {})])].map((key) => ({ key }))
  // A new record has nothing before: show its values, not "— → value" on every row.
  const isNew = !card.before || Object.values(card.before).every((v) => v === undefined || v === null || v === '')
  const value = (v: unknown, format?: CellFormat) => {
    if (v === undefined || v === null || v === '') return '—'
    if (typeof v === 'object') return JSON.stringify(v)
    const f = format ?? (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? 'date' : undefined)
    return formatValue(typeof v === 'boolean' ? String(v) : (v as string | number), f, formats)
  }
  return (
    <div className="tv-card" data-status={state.status} role="group" aria-label={card.title}>
      <div className="tv-card-title">{card.title}</div>
      {card.untrustedSources?.length ? (
        <div className="tv-card-untrusted" role="note">
          {state.status === 'confirmed' && !state.reversible
            ? <>Done after reading {card.untrustedSources.join(', ')}.</>
            : state.status === 'confirmed' || state.status === 'undone'
            ? <>Done after reading {card.untrustedSources.join(', ')}. Check it, and undo it if it’s wrong.</>
            : <>Prepared after reading {card.untrustedSources.join(', ')}. Check it before you confirm.</>}
        </div>
      ) : null}
      {card.lines?.length ? (
        <ul className="tv-card-lines">{card.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
      ) : null}
      {card.items?.length ? (
        <>
          <div className="tv-card-count">{card.items.length} {card.items.length === 1 ? 'change' : 'changes'}</div>
          <table className="tv-card-diff tv-card-items"><tbody>
            {card.items.map((it, i) => {
              const keys = card.fields ?? [...new Set([...Object.keys(it.after ?? {}), ...Object.keys(it.before ?? {})])].map((key) => ({ key } as NonNullable<Card['fields']>[number]))
              return (
                <tr key={i}>
                  <th scope="row">{it.label}</th>
                  <td>{keys.map((f) => (
                    <span key={f.key} className="tv-item-change">
                      {keys.length > 1 ? `${f.label ?? labelFor(f.key)}: ` : ''}
                      {it.before && f.key in it.before ? <><s>{value(it.before[f.key], f.format)}</s> → </> : null}
                      <b>{value(it.after?.[f.key], f.format)}</b>
                    </span>
                  ))}</td>
                </tr>
              )
            })}
          </tbody></table>
        </>
      ) : fields.length && !(card.lines?.length && !card.before && !card.after) ? (
        <table className={`tv-card-diff${isNew ? ' tv-card-new' : ''}`}><tbody>
          {fields.map((f) => (
            <tr key={f.key}>
              <th scope="row">{f.label ?? labelFor(f.key)}</th>
              {isNew ? <td>{value(card.after?.[f.key], f.format)}</td>
                : <><td>{value(card.before?.[f.key], f.format)}</td><td aria-label="becomes">→</td><td>{value(card.after?.[f.key], f.format)}</td></>}
            </tr>
          ))}
        </tbody></table>
      ) : null}
      {state.error ? <div className="tv-error" role="alert">{state.error}</div> : null}
      {state.status === 'confirmed' ? (
        <div className="tv-card-done">
          <span className="tv-card-note">{state.note ?? 'Done'}</span>
          {state.link ? <button type="button" className="tv-card-link" onClick={() => runAction({ label: state.link!.label, action: 'navigate', args: { to: state.link!.to } })}>{state.link.label}</button> : null}
          {state.reversible ? <button type="button" onClick={() => void decide('undo')}>Undo</button> : null}
        </div>
      ) : state.status === 'waiting' ? (
        <div className="tv-card-done tv-card-waiting">Waiting for approval. Nothing has changed yet.</div>
      ) : state.status === 'skipped' || state.status === 'undone' || state.status === 'expired' ? (
        <div className="tv-card-done">{{ skipped: 'Skipped', undone: 'Undone', expired: 'Expired' }[state.status]}</div>
      ) : (
          <div className="tv-card-buttons">
            <button type="button" disabled={state.status === 'busy'} onClick={() => void decide('confirm')}>Confirm</button>
            <button type="button" disabled={state.status === 'busy'} onClick={() => void decide('skip')}>Skip</button>
          </div>
        )}
    </div>
  )
}

const svg = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
)
const icons = {
  attach: svg(<path d="M21 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9" />),
  doc: svg(<><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h6" /></>),
  mic: svg(<><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></>),
  send: svg(<path d="M12 19V5M5 12l7-7 7 7" />),
  stop: <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" /></svg>,
  plus: svg(<path d="M12 5v14M5 12h14" />),
  edit: svg(<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />),
  copy: svg(<><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></>),
  check: svg(<path d="M5 12l5 5 9-10" />),
  up: svg(<path d="M7 10v11M7 10l4-7a2 2 0 0 1 3 2l-1 5h6a2 2 0 0 1 2 2.3l-1.4 7A2 2 0 0 1 17.6 21H7" />),
  down: svg(<path d="M17 14V3M17 14l-4 7a2 2 0 0 1-3-2l1-5H5a2 2 0 0 1-2-2.3l1.4-7A2 2 0 0 1 6.4 3H17" />),
  again: svg(<path d="M3 12a9 9 0 0 1 15.5-6.3L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.5 6.3L3 16M3 21v-5h5" />),
  chevron: svg(<path d="M9 6l6 6-6 6" />),
  cross: svg(<path d="M6 6l12 12M18 6L6 18" />),
  down2: svg(<path d="M12 5v14M5 12l7 7 7-7" />),
  speak: svg(<><path d="M11 5L6 9H3v6h3l5 4z" /><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" /></>),
  share: svg(<><path d="M12 15V3M8 7l4-4 4 4" /><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" /></>),
  save: svg(<><path d="M12 3v12M8 11l4 4 4-4" /><path d="M5 20h14" /></>),
  mute: svg(<><path d="M11 5L6 9H3v6h3l5 4z" /><path d="M16 9l5 6M21 9l-5 6" /></>),
}

/** True when the reply on screen already shows text, a view, a card, a button or a running step. */
function showsSomething(m: TeovoMessage | undefined): boolean {
  if (!m || m.role !== 'assistant') return false
  return m.parts.some((p) => (p.type === 'text' && p.text.trim() !== '') || p.type === 'data-view' || p.type === 'data-report' || p.type === 'data-card' || p.type === 'data-action'
    || (p.type === 'data-step' && (p.data as Step).state === 'running'))
}

/**
 * The best completion for what is being typed: a known word or name (or an earlier message) that the last one, two
 * or three words start, e.g. "chand b" → "Chand Bakers". Nothing until at least two letters, and never the same text.
 */
export function complete(text: string, words: readonly string[], phrases: readonly string[] = []): { word: string; full: string } | null {
  if (!text.trim() || /\s$/.test(text)) return null
  // A whole earlier message that this text starts.
  const lower = text.toLowerCase()
  const phrase = phrases.find((p) => p.length > text.length && p.toLowerCase().startsWith(lower) && text.length >= 3)
  if (phrase) return { word: phrase, full: phrase }
  const parts = text.split(/(\s+)/)
  for (let n = 3; n >= 1; n--) {
    const tail = parts.slice(-(n * 2 - 1)).join('')
    if (tail.trim().length < 2 || parts.length < n * 2 - 1) continue
    const t = tail.toLowerCase()
    const hit = words.find((w) => w.length > tail.length && w.toLowerCase().startsWith(t))
    if (hit) return { word: hit, full: text.slice(0, text.length - tail.length) + hit + ' ' }
  }
  return null
}

/** "2 messages left today", or for other units how much of it is used, once little is left. */
function allowanceNote(items: AllowanceItem[]): string | null {
  // Messages: when 20% or 3 or fewer are left (whichever comes first). Other units: 20%.
  const tight = items.map((a) => ({ ...a, left: Math.max(0, a.limit - a.used) }))
    .filter((a) => a.left <= (a.unit === 'messages' ? Math.max(a.limit * 0.2, 3) : a.limit * 0.2))
    .sort((a, b) => a.left / a.limit - b.left / b.limit)[0]
  if (!tight) return null
  const when = tight.period === 'day' ? 'today' : 'this month'
  const whose = tight.scope === 'tenant' ? 'Your team has' : 'You have'
  if (tight.unit === 'messages') return `${whose} ${tight.left} ${tight.left === 1 ? 'message' : 'messages'} left ${when}.`
  return `${whose} used ${Math.min(100, Math.round((tight.used / tight.limit) * 100))}% of the assistant allowance for ${when}.`
}

/** 'amount_due' → 'Amount due', 'customerName' → 'Customer name'. */
const labelFor = (key: string) => {
  const words = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** "On Orders · filter: unpaid", from what the app reported. */
export function pageText(page: Page): string {
  const where = page.title || page.path || ''
  const extra = Object.entries(page.state ?? {})
    .filter(([, v]) => v !== null && v !== '' && v !== false)
    .slice(0, 3)
    .map(([k, v]) => (v === true ? k : `${k}: ${String(v)}`))
  return [`On ${where}`, ...extra].join(' · ')
}

const show = (v: unknown) => (v === undefined || v === null ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v))

/** Server errors arrive as JSON ({ error }) or plain text; show the sentence, not the JSON. */
function errorText(e: Error): string {
  try { const j = JSON.parse(e.message) as { error?: string }; if (j.error) return j.error } catch { /* not JSON */ }
  return e.message || 'Something went wrong. Try again.'
}
