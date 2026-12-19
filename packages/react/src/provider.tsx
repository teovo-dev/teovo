import { useChat } from '@ai-sdk/react'
import { DefaultChatTransport } from 'ai'
import { early, pollTransport } from './poll.js'
import { defaultLabels, LabelsContext, type Labels } from './labels.js'
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { readFile } from './input.js'
import { isAppPath } from './paths.js'
import { noteKey, scopedKey, store } from './storage.js'
import { screenControls, screenWarning, undeclaredControls, type DeclaredScreen } from './screen-check.js'
import type { Action, AllowanceItem, Card, CardDecision, Page, Policy, Suggestions, TeovoMessage, ThreadSummary, ToolResult } from './types.js'

export interface AssistantProviderProps {
  /**
   * The words on the Full screen viewer and the Download menu around views and pictures, in the app's language. Give
   * only the ones to change; the rest stay English (see `defaultLabels`).
   */
  labels?: Partial<Labels>
  /** Where the app mounted the server handler, e.g. '/api/assistant'. The panel posts to `${endpoint}/chat`. */
  endpoint: string
  /** Continue an earlier conversation. Omitted: the first message starts a new one. */
  threadId?: string
  /** Called when a conversation starts or an earlier one is opened, so the app can remember it (e.g. in the URL). */
  onThread?: (threadId: string) => void
  /** Extra headers on every request (e.g. the app's auth token or tenant id). */
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>)
  /**
   * Apply cards in the app: called for Confirm, Skip and Undo on every card whose kind the server doesn't apply
   * itself (a kind marked { inApp: true } in createAssistant({ cards }), or with no entry there). Throw to show the
   * error on the card. Return { reversible: true } when the app can undo it. After it succeeds the decision is
   * recorded on the server (mark the kind { inApp: true }). A kind with an applier on the server still goes there:
   * POST `${endpoint}/cards/:id/:decision`, the default for every card without this.
   */
  onCard?: (card: Card, decision: CardDecision) => Promise<Partial<Card> | void> | Partial<Card> | void
  /**
   * The user pressed a button the assistant offered (open a screen, run an app action). For 'navigate', `args.to` is
   * always a path inside the app ('/orders/142'): the panel drops any other. Hand it to the app's own router only,
   * never to window.location or window.open.
   */
  onAction?: (action: Action) => void
  /**
   * After a card is confirmed, skipped or undone (by the server's applier or the app's onCard): e.g. reload the
   * screen's data so it shows the change.
   */
  onCardDecided?: (card: Card, decision: CardDecision) => void
  /**
   * A reply finished in this browser (done, stopped or failed), with the reply as shown: e.g. reload the app's own
   * screens, since the reply may have changed things (a change applied at once, a report made).
   */
  onReply?: (reply: TeovoMessage, how: { stopped: boolean; failed: boolean }) => void
  /**
   * A tool finished during a reply being written in this browser, with what it returned: e.g. move the app's own
   * screen (a map, a preview) as the assistant works, not only when the reply ends. Called once per tool call, for
   * every tool; conversations opened from History, or loaded again after a reload, call nothing. The output is what
   * the model saw: fields the server hides (`redact`) are hidden here too, and text from customers or the web is
   * still theirs, so show it as text and never use it as a link or a path. `shown` is what the tool sent for the
   * screen alone (the server's ctx.show). For one tool on one screen, see useToolResult. Default: none.
   */
  onToolResult?: (result: ToolResult) => void
  /**
   * In development, check the open screen's buttons against the screen's actions on the server (screens[].actions)
   * a second after the screen settles, and warn in the console about buttons the list doesn't name, so a button
   * added without its assistant side is noticed by the developer, not by a user. Reads button labels only; sends
   * only the screen's path. Default: on unless process.env.NODE_ENV is 'production'; false turns it off.
   */
  checkScreen?: boolean
  /**
   * Report the buttons people see on each screen to the server's screen map (decision 0008), so the assistant learns
   * which screen has what and admins see buttons it doesn't know (`<ScreenMap />`). Once per path while the
   * provider is mounted, a moment after the screen settles; never a screen the person left out with ×; labels only, not those in table rows or lists. Default: on (the
   * server keeps nothing when its screenMap is off); false turns it off.
   */
  reportScreen?: boolean
  /** Replace fetch, e.g. in tests or to call the handler in-process. */
  fetch?: typeof fetch
  /**
   * How replies reach the panel. 'stream' (default): one streamed response. 'poll': short requests, for hosts that
   * hold back streamed responses (Firebase Hosting, some proxies); needs long runs (createAssistant runs) on the server.
   */
  transport?: 'stream' | 'poll'
  /**
   * Remember the open conversation in this browser, so a reload continues it: the localStorage key, e.g. one per
   * business ('shop.chat.' + businessId). Default 'teovo:thread'. false: don't. A threadId passed in wins. Kept per
   * `userKey` when one is given.
   */
  rememberThread?: string | false
  /**
   * Who is signed in, e.g. their user id: every key the panel keeps in this browser (drafts, the open conversation,
   * the phrases they write, chips they tap, an accepted notice) is kept under it, so on a shared device one person's
   * words never show up for the next. Without it, the phrases are kept for the browser tab only. Call
   * forgetAssistant() on sign-out to clear them all. Default: none.
   */
  userKey?: string
  /**
   * Whether the chat starts open, until the person opens or closes it (remembered for the browser tab). Default: open
   * where AssistantSheet sits beside the page (wide screens), closed where it would cover the page (phones, or
   * `modal` set to true), and it takes no keyboard focus when it opens this way. false: closed until asked for.
   * true: open everywhere, also over the page.
   */
  defaultOpen?: boolean
  children: ReactNode
}


/** Runs a browser tool on the open screen: gets the model's input, returns what the model should see. Throw to refuse with a sentence. */
export type BrowserToolHandler = (input: any) => unknown | Promise<unknown>

interface AssistantState {
  chat: ReturnType<typeof useChat<TeovoMessage>>
  /** Stop the reply being written (use this, not chat.stop: with long runs it also stops it on the server). */
  stop: () => void
  threadId: string | undefined
  /** Start a fresh conversation: clears the messages; the next message creates a new thread. */
  newChat: () => void
  /** Load an earlier conversation into the panel; the next message continues it. Rejects with the sentence to show. */
  openThread: (id: string) => Promise<void>
  /** Send a form the assistant showed. The server turns it into a card, which appears under the form. */
  submitForm: (messageId: string, viewId: string, values: Record<string, unknown>) => Promise<void>
  /** Calls the handler: path under the endpoint, with the provider's headers and fetch. */
  request: (path: string, init?: RequestInit) => Promise<Response>
  setPage: (page: Page | undefined) => void
  /** Used by useAssistantContext: one screen's page under its key, or undefined to drop it. */
  registerPage: (key: string, page: Page | undefined, fallback?: boolean) => void
  /** Register (or with null, remove) a browser tool's handler; useBrowserTool does this for a screen. */
  registerBrowserTool: (name: string, run: BrowserToolHandler | null) => void
  /** Call `run` with each new result of the tool `name` (see onToolResult); returns how to stop. useToolResult does this for a screen. */
  watchToolResults: (name: string, run: (result: ToolResult) => void) => () => void
  /** The page the assistant is told about with each message (set by useAssistantContext). */
  page: Page | undefined
  /** Chips and hint for now: the screen's when the chat is idle, the follow-ups after a reply. */
  suggestions: Suggestions
  clearSuggestions: () => void
  /** Confirm, skip or undo a card. Resolves to the card as it is now; rejects with the sentence to show. */
  decideCard: (card: Card, decision: CardDecision) => Promise<Partial<Card>>
  /** Thumbs up or down on a reply (its metadata.runId), or null to take it back. */
  /** Thumbs up or down on a reply (null takes it back), with an optional note saying why. */
  rate: (runId: string, value: 'up' | 'down' | null, note?: string) => Promise<void>
  /** The tenant's notice, if any, and whether pictures may be sent. */
  policy: Policy
  /** True once this person has accepted the current notice (or there is none). */
  noticeAccepted: boolean
  acceptNotice: () => void
  /** Every limit that applies, with how much is used (refreshed after each reply). */
  allowance: AllowanceItem[]
  /** The app's words the message box completes (GET …/completions). */
  words: string[]
  onAction: AssistantProviderProps['onAction']
  /** Run a button the assistant offered: the app's onAction, then (a screen opened on a phone) the chat closes. */
  runAction: (action: Action) => void
  /** Whether the chat is open (AssistantSheet follows this unless the app controls it). */
  open: boolean
  setOpen: (open: boolean) => void
  /** True while the chat is open only because nothing said otherwise (no defaultOpen, nothing remembered): AssistantSheet then shows it only beside the page. */
  openByDefault: boolean
  /** What the panel shows: the conversation, the list of earlier ones, or what the assistant remembers. */
  view: 'chat' | 'history' | 'memory' | 'report'
  setView: (view: 'chat' | 'history' | 'memory' | 'report') => void
  /** The report the panel shows (view 'report'). */
  reportId?: string
  /** Show a report in the panel. */
  openReport: (id: string) => void
  /**
   * Add a message to the reply being written (the server's midReply 'join'): it shows at once and the reply answers it
   * too. Resolves false when it can't join (no reply running, or the server queues them): send it after the reply.
   */
  joinReply: (text: string, files?: { mediaType: string; filename?: string; url: string }[]) => Promise<boolean>
  /** The connection dropped mid-reply and the panel is reading the conversation again from the server. */
  reconnecting: boolean
  /** Lessons the assistant noticed, waiting for this person to keep or drop (with memory on). */
  memoryWaiting: number
  /** Read the waiting suggestions again (after a change under What I remember). */
  refreshMemory: () => void
  /**
   * Open the chat and send this, with pictures if given, e.g. from a button on a screen or a shared screenshot.
   * `mode` answers this one message in that mode (the server's `modes`), whatever the menu says.
   */
  ask: (text?: string, opts?: { files?: (File | Blob)[]; mode?: string }) => Promise<void>
  /** The mode replies are asked in (the server's `modes`): the person's pick, else the server's default. None when the app has no modes. */
  mode: string | undefined
  /** Pick a mode by name; it is remembered in this browser for this person. A name the server didn't offer is ignored. */
  setMode: (name: string) => void
  /** Stop telling the assistant about the screen the user is on, until they move to another one. */
  leaveOutPage: () => void
  /** True while the user has left the current screen out. */
  pageLeftOut: boolean
  /**
   * Set by AssistantSheet: whether the open chat covers the page (a phone's bottom sheet), so opening a screen from it
   * closes it; or, when the chat fills the screen, what to do instead (go back to the chat beside the page).
   */
  setCovering: (covering: boolean | (() => void)) => void
  /** Write a recording down (POST …/transcribe). Rejects with the sentence to show. Needs voice on the server. */
  transcribe: (audio: Blob) => Promise<string>
  /** Run a reader (POST …/read/:name): text, a picture or a recording in, its result out. Rejects with the sentence to show. */
  read: <T = unknown>(name: string, input: ReadInput) => Promise<T>
  /** The browser-storage key for `name` under the provider's userKey (see AssistantProviderProps.userKey). */
  keyFor: (name: string) => string
  /** The provider's userKey: whether this browser's keys belong to a known person. */
  userKey: string | undefined
}

/** What a reader is given: text, a picture or recording (File/Blob), or both. */
export type ReadInput = string | File | Blob | { text?: string; file?: File | Blob }

async function dataUrl(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer())
  let s = ''
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000))
  return `data:${blob.type || 'application/octet-stream'};base64,${btoa(s)}`
}

const Ctx = createContext<AssistantState | null>(null)

/** Whether the app runs as a development build (bundlers replace process.env.NODE_ENV). */
function isDevelopment(): boolean {
  try { return process.env.NODE_ENV !== 'production' } catch { return false }
}

/** A reply stream that has been quiet this long while a long-run reply is being written is read again. */
const STALL_MS = 25_000

/** An error the server gave with a sentence (a limit, a refusal): not a broken connection. */
function refusal(e: Error): boolean {
  try { return Boolean((JSON.parse(e.message) as { error?: string }).error) } catch { return false }
}

export function AssistantProvider(props: AssistantProviderProps) {
  const userKey = props.userKey || undefined
  const keyFor = useCallback((name: string) => scopedKey(name, userKey), [userKey])
  const threadKey = props.rememberThread === false ? null : scopedKey(props.rememberThread ?? 'teovo:thread', userKey)
  if (threadKey && props.rememberThread) noteKey(threadKey)
  const keyRef = useRef(threadKey)
  keyRef.current = threadKey
  const remember = useCallback((id: string | null) => { if (keyRef.current) store.set('local', keyRef.current, id) }, [])
  const [startThread] = useState(() => props.threadId ?? (threadKey ? store.get('local', threadKey) ?? undefined : undefined))
  const [threadId, setThreadId] = useState(startThread)
  const thread = useRef(startThread)
  // Bumped by every send, new chat and open: a conversation that arrives from the server after any of them is stale.
  // A question sent while a remembered conversation was still loading (a link that asks one, /?q=…) was stopped, and
  // its answer's tool results marked as seen, when that conversation landed on top of it.
  const epoch = useRef(0)
  // Open at the start unless the app said no or the person closed it in this tab.
  const [opened, setOpenState] = useState(() => { const v = store.get('session', 'teovo:open'); return { open: v === null ? props.defaultOpen !== false : v === '1', byDefault: v === null && props.defaultOpen === undefined } })
  const open = opened.open
  const openByDefault = opened.byDefault
  const setOpen = useCallback((v: boolean) => { setOpenState({ open: v, byDefault: false }); store.set('session', 'teovo:open', v ? '1' : '0') }, [])
  const [view, setView] = useState<'chat' | 'history' | 'memory' | 'report'>('chat')
  const [reportId, setReportId] = useState<string>()
  const openReport = useCallback((id: string) => { setReportId(id); setView('report') }, [])
  const [memoryWaiting, setMemoryWaiting] = useState(0)
  const covering = useRef<boolean | (() => void)>(false)
  const setCovering = useCallback((v: boolean | (() => void)) => { covering.current = v }, [])
  const [leftOut, setLeftOut] = useState<string | null>(null)
  const leftOutRef = useRef<string | null>(null)
  leftOutRef.current = leftOut
  const page = useRef<Page | undefined>(undefined)
  const [pageKey, setPageKey] = useState('')
  const [suggestions, setSuggestions] = useState<Suggestions>({ suggestions: [] })
  /** Counts what set the chips last, so a late answer to an older request can't replace newer ones. */
  const chipsFor = useRef(0)
  const latest = useRef(props)
  latest.current = props
  // The tenant's notice (accepted per exact wording, remembered in this browser) and whether pictures are allowed.
  const [policy, setPolicy] = useState<Policy>({ pictures: true })
  const longRuns = useRef(false)
  longRuns.current = Boolean(policy.longRuns)
  const serverCards = useRef(policy.serverCards)
  serverCards.current = policy.serverCards
  const latestModes = useRef(policy.modes)
  latestModes.current = policy.modes
  const consent = useRef<string | undefined>(undefined)
  const [accepted, setAccepted] = useState(false)
  const [allowanceItems, setAllowance] = useState<AllowanceItem[]>([])
  const [words, setWords] = useState<string[]>([])

  /** Whether the user pressed × on the screen they are on ("Don't use this screen"). */
  const isLeftOut = () => Boolean(page.current?.path && page.current.path === leftOutRef.current)
  // Browser tools the open screens have (useBrowserTool), by name.
  const browserTools = useRef(new Map<string, BrowserToolHandler>())
  // The mode replies are asked in: the person's pick (kept in this browser), while the server still offers it.
  const [picked, setPicked] = useState<string | null>(() => store.get('local', keyFor('teovo:mode')))
  useEffect(() => { setPicked(store.get('local', keyFor('teovo:mode'))) }, [keyFor])
  const mode = policy.modes?.some((m) => m.name === picked) ? picked! : policy.modes?.length ? policy.mode : undefined
  const modeNow = useRef(mode)
  modeNow.current = mode
  /** A mode for one message only (ask's `mode`). */
  const modeOnce = useRef<string | undefined>(undefined)
  const setMode = useCallback((name: string) => {
    if (!latestModes.current?.some((m) => m.name === name)) return
    store.set('local', keyFor('teovo:mode'), name)
    setPicked(name)
  }, [keyFor])
  // Only the new message goes up: the server keeps the history and checks it belongs to this person.
  const bodyFor = (messages: TeovoMessage[]) => {
    epoch.current++   // a conversation still loading must not replace what is being sent now
    const out = isLeftOut()
    const pg = out ? undefined : page.current
    // A screen the user left out tells the assistant nothing, its browser tools included.
    const tools = out ? [] : [...browserTools.current.keys()]
    // Only the mode's name: the server looks it up and checks this person may use it.
    const m = modeOnce.current ?? modeNow.current
    return { threadId: thread.current, message: messages.at(-1), page: pg, ...(consent.current ? { consent: consent.current } : {}), ...(tools.length ? { browserTools: tools } : {}), ...(m ? { mode: m } : {}) }
  }
  const headersNow = async () => {
    const h = latest.current.headers
    return typeof h === 'function' ? await h() : (h ?? {})
  }
  const seen = (res: Response) => {
    const id = res.headers.get('x-teovo-thread')
    if (id && id !== thread.current) {
      thread.current = id
      setThreadId(id)
      remember(id)
      latest.current.onThread?.(id)
    }
  }
  const transport = useMemo(() => props.transport === 'poll' ? pollTransport<TeovoMessage>({
    endpoint: props.endpoint, fetch: () => latest.current.fetch ?? fetch, headers: headersNow, body: bodyFor, seen, threadId: () => thread.current,
  }) : new DefaultChatTransport<TeovoMessage>({
    api: `${props.endpoint.replace(/\/$/, '')}/chat`,
    headers: headersNow,
    // Try again and an edit resend a message on purpose (`again`); the same message sent twice by accident is not.
    prepareSendMessagesRequest: ({ messages, trigger, messageId }) => ({ body: { ...bodyFor(messages), ...(trigger === 'regenerate-message' || messageId ? { again: true } : {}) } }),
    // Long runs: the reply this conversation is still waiting for, from its start.
    prepareReconnectToStreamRequest: () => ({ api: `${props.endpoint.replace(/\/$/, '')}/threads/${thread.current}/stream` }),
    fetch: (input, init) => early((i) => (latest.current.fetch ?? fetch)(input, { ...init, ...i }), init?.signal ?? undefined, (res) => {
      seen(res)
      void res.body?.cancel().catch(() => {})
      // Stopped before the server answered: tell it now, since with long runs a dropped request doesn't stop the reply.
      const id = res.headers.get('x-teovo-thread')
      if (id && longRuns.current) void headersNow().then((h) => (latest.current.fetch ?? fetch)(`${props.endpoint.replace(/\/$/, '')}/threads/${id}/stop`, { method: 'POST', headers: h })).catch(() => {})
    }, seen),
  }), [props.endpoint, props.transport])   // eslint-disable-line react-hooks/exhaustive-deps

  const afterReply = useRef<() => void>(() => {})
  // Long runs: a reply picked up again by another server is read afresh, from its start.
  const readAgain = useRef(false)
  const reread = useRef<() => void>(() => {})
  // When the reply last showed signs of life: a change to it, or the server saying it is still being written.
  const lastActivity = useRef(Date.now())
  const shownData = useRef(new Map<string, unknown>())
  // What a kept answer's tools showed (the server's cache.shown): no tool call comes with it, so it is handed to the
  // app when the reply ends, as its own result.
  const replayed = useRef<{ callId: string; name: string; data: unknown; input?: unknown; output?: unknown }[]>([])
  const handResults = useRef((_messages: readonly TeovoMessage[]) => {})
  const handResult = useRef((_result: ToolResult) => {})
  const chat = useChat<TeovoMessage>({
    transport,
    onData: (part) => {
      if (part.type === 'data-suggestions') { chipsFor.current++; setSuggestions(part.data as Suggestions) }
      if ((part as { type: string }).type === 'data-resumed') readAgain.current = true
      if ((part as { type: string }).type === 'data-alive') lastActivity.current = Date.now()   // a long tool, a queue wait
      // What a tool sent for the screen alone (ctx.show): kept until that call's result is handed to the app.
      if ((part as { type: string }).type === 'data-shown') {
        const d = (part as unknown as { data: { callId: string; name: string; data: unknown; replayed?: boolean; input?: unknown; output?: unknown } }).data
        if (d.replayed) replayed.current.push(d); else shownData.current.set(d.callId, d.data)
      }
      if ((part as { type: string }).type === 'data-browser-call') void answerBrowser.current((part as unknown as { data: { runId: string; callId: string; name: string; input: unknown } }).data)
    },
    onFinish: ({ message, isAbort, isError }) => {
      if (readAgain.current) { readAgain.current = false; reread.current(); return }
      afterReply.current()
      // A quick reply can end before the screen has drawn its tools: their results still come before onReply.
      const again = replayed.current.splice(0)
      if (message?.role === 'assistant') {
        for (const r of again) handResult.current({ id: r.callId, name: r.name, input: r.input, output: r.output, shown: r.data, messageId: message.id })
        handResults.current([message])
      }
      if (message?.role === 'assistant') latest.current.onReply?.(message, { stopped: Boolean(isAbort), failed: Boolean(isError) })
    },
    onError: (e) => {
      afterReply.current()   // a refused message (a limit) changes what is left too
      // A broken connection (not a refusal with a sentence): read the conversation again from the server.
      if (!refusal(e)) recoverRef.current()
    },
  })

  // The screen's own suggestions: fetched when the panel opens, when the screen changes (also mid-conversation: the
  // user moved, so the last reply's follow-ups no longer fit), and on New chat.
  const empty = chat.messages.length === 0
  const shownFor = useRef<string | null>(null)
  useEffect(() => {
    // Not when a conversation merely starts: the reply brings its own follow-ups.
    if (!empty && shownFor.current === pageKey) return
    shownFor.current = pageKey
    // An answer counts unless something newer took its place: another screen's request, a sent message or a reply's
    // follow-ups. Not when a remembered conversation loads meanwhile (a reload): that used to drop the chips.
    const asked = ++chipsFor.current
    void (async () => {
      const p = latest.current
      // Sent as a body, not a query string: a screen's title and record are personal, and addresses end up in logs.
      const q: Record<string, string> = {}
      const pg = page.current
      if (pg?.path) q.path = pg.path
      if (pg?.title) q.title = pg.title
      if (pg?.record) { q.recordType = pg.record.type; q.recordId = pg.record.id }
      try {
        const h = typeof p.headers === 'function' ? await p.headers() : (p.headers ?? {})
        const res = await (p.fetch ?? fetch)(`${p.endpoint.replace(/\/$/, '')}/suggestions`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify(q) })
        const body = res.ok ? (await res.json()) as Suggestions : null
        if (body && asked === chipsFor.current) setSuggestions(body)
      } catch { /* chips are a nicety; the panel works without them */ }
    })()
  }, [empty, pageKey, props.endpoint])

  // The screen map (reportScreen): the buttons on this screen, once per path while the provider is mounted (the
  // server keeps one report per person, screen and record in ten minutes). Not a screen the person left out.
  const reported = useRef(new Set<string>())
  useEffect(() => {
    const path = page.current?.path?.split(/[?#]/)[0]
    if (!path || props.reportScreen === false || typeof document === 'undefined' || reported.current.has(path) || isLeftOut()) return
    const timer = setTimeout(() => {
      if (page.current?.path?.split(/[?#]/)[0] !== path || isLeftOut()) return
      const controls = screenControls(document)
      reported.current.add(path)
      if (!controls.length) return
      void (async () => {
        const p = latest.current
        try {
          const h = typeof p.headers === 'function' ? await p.headers() : (p.headers ?? {})
          await (p.fetch ?? fetch)(`${p.endpoint.replace(/\/$/, '')}/screens/seen`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ path, controls }) })
        } catch { /* the map is a nicety */ }
      })()
    }, 1500)
    return () => clearTimeout(timer)
  }, [pageKey, props.reportScreen])

  // The development check (checkScreen): once per screen path per page load, after the screen has settled.
  const checkedScreens = useRef(new Set<string>())
  useEffect(() => {
    const path = page.current?.path?.split(/[?#]/)[0]
    if (!path || !(props.checkScreen ?? isDevelopment()) || typeof document === 'undefined' || checkedScreens.current.has(path)) return
    const timer = setTimeout(() => {
      checkedScreens.current.add(path)
      void (async () => {
        const p = latest.current
        try {
          const h = typeof p.headers === 'function' ? await p.headers() : (p.headers ?? {})
          const res = await (p.fetch ?? fetch)(`${p.endpoint.replace(/\/$/, '')}/screens`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ path }) })
          const body = res.ok ? (await res.json()) as { screen: DeclaredScreen | null } : null
          if (!body?.screen || page.current?.path?.split(/[?#]/)[0] !== path) return
          const warning = screenWarning(body.screen, undeclaredControls(document, body.screen))
          if (warning) console.warn(warning)
        } catch { /* a development aid: never in the way */ }
      })()
    }, 1000)
    return () => clearTimeout(timer)
  }, [pageKey, props.checkScreen])

  const request = useCallback(async (path: string, init: RequestInit = {}) => {
    const p = latest.current
    const h = typeof p.headers === 'function' ? await p.headers() : (p.headers ?? {})
    return (p.fetch ?? fetch)(`${p.endpoint.replace(/\/$/, '')}${path}`, { ...init, headers: { ...h, ...(init.headers as Record<string, string> | undefined) } })
  }, [])

  // A browser tool the reply asked for: run the screen's handler and send its answer (or its refusal) back.
  const answerBrowser = useRef(async (_c: { runId: string; callId: string; name: string; input: unknown }) => {})
  answerBrowser.current = async ({ runId, callId, name, input }) => {
    const run = browserTools.current.get(name)
    let body: { output?: unknown; error?: string }
    try {
      if (isLeftOut()) throw new Error('The user asked not to use this screen.')
      if (!run) throw new Error('That screen is not open any more.')
      body = { output: (await run(input)) ?? null }
    } catch (e) { body = { error: e instanceof Error ? e.message : String(e) } }
    await request(`/runs/${encodeURIComponent(runId)}/browser/${encodeURIComponent(callId)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {})
  }
  const registerBrowserTool = useCallback((name: string, run: BrowserToolHandler | null) => {
    if (run) browserTools.current.set(name, run); else browserTools.current.delete(name)
  }, [])

  // Tool results handed to the app (onToolResult, useToolResult): each tool call once, and only those that arrive
  // while a reply is written here. A conversation loaded from the server is marked as seen, so opening an old one
  // (or a reload) doesn't replay what its tools once showed.
  const seenResults = useRef(new Set<string>())
  const resultWatchers = useRef(new Set<{ name: string; run: (result: ToolResult) => void }>())
  const watchToolResults = useCallback((name: string, run: (result: ToolResult) => void) => {
    const w = { name, run }
    resultWatchers.current.add(w)
    return () => { resultWatchers.current.delete(w) }
  }, [])
  handResult.current = (r) => {
    if (seenResults.current.has(r.id)) return
    seenResults.current.add(r.id)
    // One screen's handler that throws must not stop the others, or the reply.
    const tell = (run: (result: ToolResult) => void) => { try { run(r) } catch (e) { console.error(e) } }
    if (latest.current.onToolResult) tell(latest.current.onToolResult)
    for (const w of [...resultWatchers.current]) if (w.name === r.name) tell(w.run)
  }
  handResults.current = (messages) => {
    for (const r of toolResults(messages)) {
      if (seenResults.current.has(r.id)) continue
      if (shownData.current.has(r.id)) { r.shown = shownData.current.get(r.id); shownData.current.delete(r.id) }
      handResult.current(r)
    }
  }
  useEffect(() => { handResults.current(chat.messages) }, [chat.messages])

  const openThread = useCallback(async (id: string) => {
    const mine = ++epoch.current
    const res = await request(`/threads/${encodeURIComponent(id)}`)
    const body = (await res.json().catch(() => ({}))) as { messages?: TeovoMessage[]; running?: string; error?: string }
    if (epoch.current !== mine) return   // something was sent, or another conversation opened, while this one loaded
    if (!res.ok || !body.messages) throw new Error(body.error ?? 'That conversation could not be opened.')
    chat.stop()
    thread.current = id
    setThreadId(id)
    for (const r of toolResults(body.messages)) seenResults.current.add(r.id)
    chat.setMessages(body.messages)
    // A reply still being written (long runs): carry on showing it.
    if (body.running) void chat.resumeStream()
    remember(id)
    latest.current.onThread?.(id)   // so the app can remember it, and a reload continues this conversation
  }, [chat, request, remember])

  const submitForm = useCallback(async (messageId: string, viewId: string, values: Record<string, unknown>) => {
    if (!thread.current) throw new Error('Send a message first.')
    const res = await request(`/threads/${thread.current}/views/${encodeURIComponent(viewId)}/submit`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ values }),
    })
    const body = (await res.json().catch(() => ({}))) as { card?: Card; error?: string }
    if (!res.ok || !body.card) throw new Error(body.error ?? 'The form could not be sent.')
    const card = body.card
    chat.setMessages((list) => list.map((m) => (m.id !== messageId ? m : {
      ...m,
      parts: m.parts.flatMap((p) => (p.type === 'data-view' && p.id === viewId
        ? [{ ...p, data: { ...p.data, submitted: card.id, values: values as Record<string, string> } }, { type: 'data-card' as const, id: card.id, data: card }]
        : [p])),
    })))
  }, [chat, request])

  // Continue the conversation the app passed in, e.g. from the URL.
  const initial = useRef(startThread)
  useEffect(() => {
    const id = initial.current
    initial.current = undefined
    // A remembered conversation that is gone (removed, or another person's on a shared browser): start fresh.
    if (id) openThread(id).catch(() => { if (thread.current === id) { thread.current = undefined; setThreadId(undefined) } remember(null) })
  }, [openThread, remember])

  // A dropped connection mid-reply (the network, or the server that was writing it stopped): read the conversation as
  // the server has it. A reply that finished shows whole; one still being written (long runs) is read again from its
  // start, from whichever server carries it on. While the server can't be reached, it tries again, waiting longer.
  const [reconnecting, setReconnecting] = useState(false)
  const recovering = useRef(false)
  const recoverRef = useRef<() => void>(() => {})
  recoverRef.current = () => {
    const id = thread.current
    if (!id || recovering.current) return
    recovering.current = true
    setReconnecting(true)
    void (async () => {
      for (let wait = 1000; recovering.current && thread.current === id; wait = Math.min(wait * 2, 30_000)) {
        await new Promise((r) => setTimeout(r, wait))
        if (!recovering.current || thread.current !== id) break
        if (typeof navigator !== 'undefined' && navigator.onLine === false) continue
        try {
          await openThread(id)
          chat.clearError()
          break
        } catch { /* not reachable yet: try again */ }
      }
      recovering.current = false
      setReconnecting(false)
    })()
  }
  // A stream that has gone quiet for long while a reply is being written: the connection may be dead without an
  // error (a proxy holding it open after the server stopped). Long runs only: read it again from the server.
  useEffect(() => { lastActivity.current = Date.now() }, [chat.messages, chat.status])
  useEffect(() => {
    if (!policy.longRuns || (chat.status !== 'streaming' && chat.status !== 'submitted')) return
    const t = setInterval(() => {
      if (Date.now() - lastActivity.current > STALL_MS) { lastActivity.current = Date.now(); recoverRef.current() }
    }, 2000)
    return () => clearInterval(t)
  }, [policy.longRuns, chat.status])
  // Back online, or back on screen after a while (a phone that slept): a reply that broke or went quiet is read again.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const check = () => {
      if (chat.status === 'error' && chat.error && !refusal(chat.error)) recoverRef.current()
      else if ((chat.status === 'streaming' || chat.status === 'submitted') && policy.longRuns && Date.now() - lastActivity.current > 5000) recoverRef.current()
    }
    const visible = () => { if (document.visibilityState === 'visible') check() }
    window.addEventListener('online', check)
    document.addEventListener('visibilitychange', visible)
    return () => { window.removeEventListener('online', check); document.removeEventListener('visibilitychange', visible) }
  }, [chat.status, chat.error, policy.longRuns])

  reread.current = () => {
    chat.setMessages((list) => (list.at(-1)?.role === 'assistant' ? list.slice(0, -1) : list))
    void chat.resumeStream()
  }

  /** Stop the reply being written. With long runs the server is told, since closing the stream doesn't stop it. */
  const stop = useCallback(() => {
    if (policy.longRuns && thread.current) void request(`/threads/${thread.current}/stop`, { method: 'POST' }).catch(() => {})
    void chat.stop()
  }, [chat, policy.longRuns, request])

  const newChat = useCallback(() => {
    epoch.current++
    chat.stop()
    thread.current = undefined
    setThreadId(undefined)
    remember(null)
    chat.setMessages([])
    setView('chat')
  }, [chat, remember])

  // Someone else signed in without the provider remounting: their conversation, not the last person's.
  const userBefore = useRef(userKey)
  useEffect(() => {
    if (userBefore.current === userKey) return
    userBefore.current = userKey
    chat.stop()
    chat.setMessages([])
    const id = threadKey ? store.get('local', threadKey) ?? undefined : undefined
    thread.current = undefined
    setThreadId(undefined)
    if (id) openThread(id).catch(() => remember(null))
  }, [userKey])   // eslint-disable-line react-hooks/exhaustive-deps

  const setPage = useCallback((p: Page | undefined) => {
    page.current = p
    setPageKey(JSON.stringify(p ?? null))
  }, [])
  // Pages from useAssistantContext calls. The newest one that isn't a fallback wins; a fallback (say, the layout
  // naming every screen) shows only while no screen names itself, whatever order React ran their effects in.
  const pages = useRef(new Map<string, { page: Page; fallback: boolean; seq: number }>())
  const pageSeq = useRef(0)
  const registerPage = useCallback((key: string, p: Page | undefined, fallback = false) => {
    const all = pages.current
    if (p) all.set(key, { page: p, fallback, seq: all.get(key)?.seq ?? ++pageSeq.current })
    else all.delete(key)
    const best = [...all.values()].sort((a, b) => Number(a.fallback) - Number(b.fallback) || b.seq - a.seq)[0]
    setPage(best?.page)
  }, [setPage])
  const clearSuggestions = useCallback(() => { chipsFor.current++; setSuggestions({ suggestions: [] }) }, [])

  useEffect(() => {
    let live = true
    request('/policy').then(async (res) => {
      if (!res.ok || !live) return
      const p = (await res.json()) as Policy
      setPolicy(p)
      const key = p.noticeId ? keyFor(`teovo-notice:${p.noticeId}`) : ''
      let ok = !p.notice
      try { ok ||= Boolean(key && localStorage.getItem(key)) } catch { /* storage off: ask again */ }
      consent.current = ok && p.noticeId ? p.noticeId : undefined
      setAccepted(ok)
    }).catch(() => {})
    return () => { live = false }
  }, [request, props.endpoint, keyFor])

  // The app's words for completing as people type (customers, products, phrases): loaded once.
  useEffect(() => {
    let live = true
    request('/completions').then(async (res) => { if (res.ok && live) setWords(((await res.json()) as { words?: string[] }).words ?? []) }).catch(() => {})
    return () => { live = false }
  }, [request])

  const acceptNotice = useCallback(() => {
    if (!policy.noticeId) return
    store.set('local', keyFor(`teovo-notice:${policy.noticeId}`), new Date().toISOString())
    consent.current = policy.noticeId
    setAccepted(true)
  }, [policy.noticeId, keyFor])

  // How much is left: on open, and after each reply finishes.
  const refreshAllowance = useCallback(() => {
    request('/allowance').then(async (res) => { if (res.ok) setAllowance(((await res.json()) as { allowance?: AllowanceItem[] }).allowance ?? []) }).catch(() => {})
  }, [request])
  useEffect(() => { refreshAllowance() }, [refreshAllowance])
  const joinReply = useCallback(async (text: string, files: { mediaType: string; filename?: string; url: string }[] = []) => {
    if (policy.midReply === 'queue' || !thread.current) return false
    const message: TeovoMessage = { id: crypto.randomUUID(), role: 'user', parts: [...files.map((f) => ({ type: 'file' as const, ...f })), ...(text ? [{ type: 'text' as const, text }] : [])], metadata: { at: new Date().toISOString() } } as TeovoMessage
    const res = await request('/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(bodyFor([message])) }).catch(() => null)
    if (!res) return false
    if (res.status === 202) {
      // Shown at once, before the reply being written: that is where it is kept, and the reply answers it too.
      chat.setMessages((ms) => {
        const last = ms.at(-1)
        return last?.role === 'assistant' ? [...ms.slice(0, -1), message, last] : [...ms, message]
      })
      return true
    }
    if (res.ok) {
      // The reply ended just before: the server answered this one on its own. Show the conversation as saved.
      await res.text().catch(() => '')
      if (thread.current) await openThread(thread.current)
      return true
    }
    await res.text().catch(() => '')
    return false
  }, [policy.midReply, request, chat])   // eslint-disable-line react-hooks/exhaustive-deps

  // Lessons the assistant noticed (after a correction, a thumbs-down note, an undone change), waiting for this person.
  const refreshMemory = useCallback(() => {
    if (!policy.memory) return
    request('/memories').then(async (res) => {
      if (!res.ok) return
      const b = (await res.json()) as { memories: { status: string }[] }
      setMemoryWaiting(b.memories.filter((m) => m.status === 'suggested').length)
    }).catch(() => {})
  }, [request, policy.memory])
  useEffect(() => { refreshMemory() }, [refreshMemory])
  afterReply.current = () => { refreshAllowance(); refreshMemory() }

  const rate = useCallback(async (runId: string, value: 'up' | 'down' | null, note?: string) => {
    const res = await request(`/runs/${encodeURIComponent(runId)}/rating`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value, ...(note?.trim() ? { note: note.trim() } : {}) }) })
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Could not save that.')
    if (value === 'down' && note?.trim()) refreshMemory()
  }, [request, refreshMemory])

  const decideCard = useCallback(async (card: Card, decision: CardDecision): Promise<Partial<Card>> => {
    const p = latest.current
    // A kind the server applies goes to the server whatever the app set: calling onCard too would apply it twice,
    // and a refusal there (a role, a rule on the change) would never reach the card.
    if (p.onCard && !serverCards.current?.includes(card.kind)) {
      const done = (await p.onCard(card, decision)) ?? {}
      // The app applied it; tell the server what happened, so the card keeps its state after a reload and the
      // assistant knows the outcome. A server with no entry for the kind refuses this harmlessly.
      const h = typeof p.headers === 'function' ? await p.headers() : (p.headers ?? {})
      await (p.fetch ?? fetch)(`${p.endpoint.replace(/\/$/, '')}/cards/${card.id}/${decision}`, {
        method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ reversible: done.reversible === true }),
      }).catch(() => undefined)
      p.onCardDecided?.({ ...card, ...done }, decision)
      return done
    }
    const h = typeof p.headers === 'function' ? await p.headers() : (p.headers ?? {})
    const res = await (p.fetch ?? fetch)(`${p.endpoint.replace(/\/$/, '')}/cards/${card.id}/${decision}`, { method: 'POST', headers: h })
    const body = (await res.json().catch(() => ({}))) as { card?: Card; error?: string }
    if (!res.ok) throw new Error(body.error ?? 'Something went wrong. Nothing was changed.')
    p.onCardDecided?.({ ...card, ...body.card }, decision)
    return body.card ?? {}
  }, [])

  const parsedPage = useMemo(() => (pageKey && pageKey !== 'null' ? JSON.parse(pageKey) as Page : undefined), [pageKey])
  const pageLeftOut = Boolean(parsedPage?.path && parsedPage.path === leftOut)
  const currentPage = pageLeftOut ? undefined : parsedPage
  const leaveOutPage = useCallback(() => setLeftOut(page.current?.path ?? null), [])

  const runAction = useCallback((a: Action) => {
    // Only a path inside the app is opened: '//evil.test' or '/\\evil.test' would leave it.
    if (a.action === 'navigate' && !isAppPath(a.args?.to)) return
    latest.current.onAction?.(a)
    // On a phone the chat covers the screen it just opened: close it so the user sees that screen.
    if (a.action === 'navigate' && typeof covering.current === 'function') covering.current()
    else if (a.action === 'navigate' && covering.current) setOpen(false)
  }, [setOpen])

  const ask = useCallback(async (text?: string, opts: { files?: (File | Blob)[]; mode?: string } = {}) => {
    setView('chat')
    setOpen(true)
    const files = await Promise.all((opts.files ?? []).map((f) => readFile(f instanceof File ? f : new File([f], 'picture.jpg', { type: f.type || 'image/jpeg' }))))
    const words = text?.trim() ?? ''
    if (!words && !files.length) return
    // Not over a reply that is still coming, and not before the person has accepted the notice: the chat is open for them.
    if (chat.status === 'streaming' || chat.status === 'submitted' || !accepted) return
    // A mode for this message alone: read when the request is built, then dropped.
    modeOnce.current = opts.mode && latestModes.current?.some((m) => m.name === opts.mode) ? opts.mode : undefined
    try {
      await chat.sendMessage({ text: words || 'What is this?', ...(files.length ? { files: files.map((f) => ({ type: 'file' as const, mediaType: f.mediaType, filename: f.name, url: f.url })) } : {}) })
    } finally { modeOnce.current = undefined }
  }, [chat, accepted, setOpen])

  const sentence = async (res: Response, fallback: string) => ((await res.json().catch(() => ({}))) as { error?: string }).error ?? fallback

  const transcribe = useCallback(async (audio: Blob) => {
    const res = await request('/transcribe', { method: 'POST', headers: { 'content-type': audio.type || 'audio/webm' }, body: audio })
    if (!res.ok) throw new Error(await sentence(res, 'Voice isn’t working right now. Type it instead.'))
    return ((await res.json()) as { text: string }).text
  }, [request])

  const read = useCallback(async <T,>(name: string, input: ReadInput): Promise<T> => {
    const given = typeof input === 'string' ? { text: input } : input instanceof Blob ? { file: input } : input
    const body: Record<string, unknown> = {}
    if (given.text?.trim()) body.text = given.text
    if (given.file) {
      const f = given.file
      if (f.type.startsWith('image/')) {
        // Pictures are made smaller first, like in the chat: phones take very large photos.
        const small = await readFile(f instanceof File ? f : new File([f], 'picture.jpg', { type: f.type }))
        body.image = { data: small.url, mediaType: small.mediaType }
      } else if (f.type.startsWith('audio/') || f.type.startsWith('video/')) {
        body.audio = { data: await dataUrl(f), mediaType: f.type.split(';')[0] }
      } else throw new Error('Use a picture or a recording.')
    }
    const res = await request(`/read/${encodeURIComponent(name)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (!res.ok) throw new Error(await sentence(res, 'Could not read that. Try again, or fill it in by hand.'))
    return ((await res.json()) as { result: T }).result
  }, [request])

  const value = useMemo<AssistantState>(() => ({ chat, stop, threadId, newChat, openThread, submitForm, request, setPage, registerPage, registerBrowserTool, watchToolResults, page: currentPage, suggestions, clearSuggestions, decideCard, rate, policy, noticeAccepted: accepted, acceptNotice, allowance: allowanceItems, words, onAction: props.onAction,
    runAction, open, setOpen, openByDefault, view, setView, reportId, openReport, memoryWaiting, refreshMemory, joinReply, reconnecting, ask, mode, setMode, leaveOutPage, pageLeftOut, setCovering, transcribe, read, keyFor, userKey }),
    [chat, stop, threadId, newChat, openThread, submitForm, request, setPage, registerPage, registerBrowserTool, watchToolResults, currentPage, suggestions, clearSuggestions, decideCard, rate, policy, accepted, acceptNotice, allowanceItems, words, props.onAction,
      runAction, open, setOpen, openByDefault, view, reportId, openReport, memoryWaiting, refreshMemory, joinReply, reconnecting, ask, mode, setMode, leaveOutPage, pageLeftOut, setCovering, transcribe, read, keyFor, userKey])
  const labels = useMemo(() => ({ ...defaultLabels, ...props.labels }), [props.labels])
  return <Ctx.Provider value={value}><LabelsContext.Provider value={labels}>{props.children}</LabelsContext.Provider></Ctx.Provider>
}

/** The assistant's name from the server's config, or undefined (also outside a provider). */
export function useAssistantName(): string | undefined {
  return useContext(Ctx)?.policy.name
}

/**
 * A reader from a screen: read(input) runs it; result, busy and error follow. E.g. "describe a product" fills the
 * form: const r = useReader<Draft>('product'); … await r.read(text). `onError` hears why a read failed, e.g. to show
 * a toast; read then resolves to null.
 */
export function useReader<T = unknown>(name: string, opts: { onError?: (message: string) => void } = {}) {
  const { read: run } = useAssistant()
  const [result, setResult] = useState<T | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const onError = useRef(opts.onError)
  onError.current = opts.onError
  const read = useCallback(async (input: ReadInput): Promise<T | null> => {
    setBusy(true); setError(null)
    try { const r = await run<T>(name, input); setResult(r); return r }
    catch (e) { const m = e instanceof Error ? e.message : String(e); setError(m); onError.current?.(m); return null }
    finally { setBusy(false) }
  }, [run, name])
  const reset = useCallback(() => { setResult(null); setError(null) }, [])
  return { read, result, busy, error, reset }
}

/** The provider's state, or null outside one (for parts that also work on their own, like AssistantSheet). */
export function useOptionalAssistant(): AssistantState | null {
  return useContext(Ctx)
}

/** The conversation: messages, send, stop, status, newChat. For apps that draw their own panel. */
export function useAssistant(): AssistantState {
  const v = useContext(Ctx)
  if (!v) throw new Error('useAssistant must be used inside <AssistantProvider>')
  return v
}

/** This person's earlier conversations, newest first. Refreshes when a new conversation starts. */
export function useThreads(limit = 30, query = '') {
  const { request, threadId } = useAssistant()
  const [threads, setThreads] = useState<ThreadSummary[]>([])
  const [error, setError] = useState<string>()
  const q = query.trim()
  const refresh = useCallback(async () => {
    try {
      // A search goes as a body, not in the address: its words may name a customer.
      const res = q
        ? await request('/threads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ limit, q }) })
        : await request(`/threads?limit=${limit}`)
      const body = (await res.json()) as { threads?: ThreadSummary[]; error?: string }
      if (!res.ok) throw new Error(body.error ?? 'Could not load conversations.')
      setThreads(body.threads ?? [])
      setError(undefined)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }, [request, limit, q])
  // A search waits for a pause in typing; the plain list loads at once.
  useEffect(() => {
    if (!q) { void refresh(); return }
    const t = setTimeout(() => void refresh(), 250)
    return () => clearTimeout(t)
  }, [refresh, threadId, q])
  const archive = useCallback(async (id: string) => {
    const res = await request(`/threads/${encodeURIComponent(id)}/archive`, { method: 'POST' })
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Could not remove it.')
    setThreads((t) => t.filter((x) => x.id !== id))
  }, [request])
  const change = useCallback(async (id: string, patch: { title?: string; pinned?: boolean }) => {
    const res = await request(`/threads/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) })
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Could not change it.')
    await refresh()   // pinned ones move to the top
  }, [request, refresh])
  const rename = useCallback((id: string, title: string) => change(id, { title }), [change])
  const pin = useCallback((id: string, pinned: boolean) => change(id, { pinned }), [change])
  return { threads, error, refresh, archive, rename, pin }
}

/**
 * Tell the assistant which screen the user is on. Call it in each screen; the latest mounted screen wins, and leaving
 * the screen clears it. `fallback: true` is for one call high up (e.g. the layout naming every route): it is used
 * only while no screen names itself, so a record screen's "Order #4 · Kavya" always beats the layout's "An order".
 */
/**
 * Give the assistant a browser tool on this screen, e.g. reading the document open in an editor. The server side is
 * browserTool({ name, description, input }); the model is offered it only while a screen that has it is open. The
 * handler gets the model's input and returns what the model should see; throw to refuse with a sentence. What it
 * returns counts as outside text (cards made after it wait for Confirm) unless the server's tool says trusted: true.
 */
export function useBrowserTool(name: string, run: BrowserToolHandler): void {
  const { registerBrowserTool } = useAssistant()
  const latestRun = useRef(run)
  latestRun.current = run
  useEffect(() => {
    registerBrowserTool(name, (input) => latestRun.current(input))
    return () => registerBrowserTool(name, null)
  }, [name, registerBrowserTool])
}

/** The finished tool calls in these messages, in order. A tool that failed has no result. */
function toolResults(messages: readonly TeovoMessage[]): ToolResult[] {
  const out: ToolResult[] = []
  for (const m of messages) {
    if (m.role !== 'assistant') continue
    for (const p of m.parts) {
      const t = p as unknown as { type: string; toolCallId?: string; toolName?: string; state?: string; input?: unknown; output?: unknown; preliminary?: boolean }
      if (t.state !== 'output-available' || t.preliminary || typeof t.toolCallId !== 'string') continue
      const name = t.type === 'dynamic-tool' ? t.toolName : t.type.startsWith('tool-') ? t.type.slice(5) : undefined
      if (name) out.push({ id: t.toolCallId, name, input: t.input, output: t.output, messageId: m.id })
    }
  }
  return out
}

/**
 * Do something on this screen each time the assistant's tool `name` finishes, with what it returned: a map screen
 * calls useToolResult('show_place', (r) => flyTo(r.output)) and moves while the reply is still being written. Only
 * results that arrive during a reply in this browser, each once, and only while this screen is mounted (see
 * onToolResult on the provider, which gets every tool's). It shows things; a change to data still goes through a card.
 */
export function useToolResult<Output = unknown, Input = unknown, Shown = unknown>(name: string, run: (result: ToolResult<Output, Input, Shown>) => void): void {
  const { watchToolResults } = useAssistant()
  const latestRun = useRef(run)
  latestRun.current = run
  useEffect(() => watchToolResults(name, (r) => latestRun.current(r as ToolResult<Output, Input, Shown>)), [name, watchToolResults])
}

export function useAssistantContext(page: Page, opts: { fallback?: boolean } = {}): void {
  const { registerPage } = useAssistant()
  const key = useId()
  const { path, title } = page
  const type = page.record?.type, id = page.record?.id
  const state = page.state ? JSON.stringify(page.state) : ''
  const empty = !path && !title && !(type && id) && !state
  const fallback = opts.fallback === true
  useEffect(() => {
    registerPage(key, empty ? undefined : { path, title, ...(type && id ? { record: { type, id } } : {}), ...(state ? { state: JSON.parse(state) as Page['state'] } : {}) }, fallback)
    return () => registerPage(key, undefined)
  }, [registerPage, key, empty, fallback, path, title, type, id, state])
}
