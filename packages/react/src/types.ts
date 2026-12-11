import type { UIMessage } from 'ai'

/** The screen the user is on. The server adds it to the model's instructions. */
export interface Page {
  path?: string
  title?: string
  /** The record open on screen; the server's `screen` callback looks it up as the user. */
  record?: { type: string; id: string }
  /** What the screen shows right now: filters, selected rows, a draft. Small, flat values only. */
  state?: Record<string, string | number | boolean | null>
}

/** Chips above the input; the box's placeholder for this screen; example questions it shows in turn (Tab takes one). */
/** A chip from the app's data checks or this person's repeated questions: `label` is shown, `ask` is sent. */
export interface Nudged { id: string; label: string; ask: string; from: 'check' | 'habit' }
export interface Suggestions { suggestions: string[]; placeholder?: string; examples?: string[]; nudges?: Nudged[]; /** Chips a tap puts in the box to read and send, instead of sending (the model's, after outside text). */ fill?: string[] }

/** Links under an answer to the records it came from. */
export interface Sources { links: { label: string; to: string }[] }

/** A change the user must confirm (a `propose` tool's result, saved by the server). */
export interface Card {
  id: string
  threadId: string
  runId: string
  kind: string
  title: string
  before?: Record<string, unknown>
  after?: Record<string, unknown>
  payload: unknown
  status: 'shown' | 'confirmed' | 'skipped' | 'undone' | 'expired' | 'waiting_for_approval'
  /** After confirming: whether the app can take the change back. */
  reversible?: boolean
  /** Outside text the assistant read before preparing it, e.g. ['customer note']. */
  untrustedSources?: string[]
  /** Which values to show, in order, with labels and formats. */
  fields?: { key: string; label?: string; format?: 'text' | 'number' | 'money' | 'date' }[]
  /** A change to many records: each row's own before and after. */
  items?: { label: string; before?: Record<string, unknown>; after?: Record<string, unknown> }[]
  version?: number
  /** The change in plain sentences, written by the app's code. */
  lines?: string[]
  /** After confirming (in the answer to it, or on a low-risk card applied at once): what applying it said, e.g. "Sale #12 saved". */
  note?: string
  /** After confirming: where to see the result, e.g. { label: 'Open', to: '/sales/12' }. */
  link?: { label: string; to: string }
}

/** One conversation in the history list. */
export interface ThreadSummary { id: string; title: string | null; createdAt: string; updatedAt: string; /** Pinned to the top of History. */ pinned?: boolean }

export type CardDecision = 'confirm' | 'skip' | 'undo'

/** A button under the reply (an `action` tool's result). */
export interface Action { label: string; action: string; args?: Record<string, unknown> }

/**
 * A tool call that finished during a reply (onToolResult, useToolResult). `output` is what the tool returned, as the
 * model saw it: hidden fields are hidden, and outside text is marked as such. `shown` is what it sent for the screen only.
 */
export interface ToolResult<Output = unknown, Input = unknown, Shown = unknown> {
  /** The tool call's id: the same call is never handed over twice. */
  id: string
  /** The tool's name (defineTool's `name`). */
  name: string
  /** What the model asked the tool for. */
  input: Input
  output: Output
  /**
   * What the tool sent for the screen alone (the server's `ctx.show`): the model never read it and `redact` did not
   * touch it. Undefined when the tool showed nothing.
   */
  shown?: Shown
  /** The reply it belongs to. */
  messageId: string
}

/** A tool the assistant is running, shown as a short line while it works. */
export interface Step {
  name: string
  state: 'running' | 'done'
  /** read (looked something up), propose (prepared a change), action (offered a button). */
  kind?: 'read' | 'propose' | 'action'
  /** The tool's own label from the server (defineTool's `label`), e.g. "Looked at the order". */
  label?: string
  /** How long it took, once done. */
  ms?: number
  /** Why it failed, if it did (the model saw this too). */
  error?: string
}

/** The data parts Teovo's server streams. Same names as on the server: data-card, data-step, data-action. */
/** A view the assistant showed: its name, its data, and for a form whether it was sent. */
export interface View { view: string; data: any; submitted?: string; values?: Record<string, string | number | boolean | null> }

export type TeovoData = { card: Card; step: Step; action: Action; suggestions: Suggestions; view: View; sources: Sources; report: { id: string; firstId: string; version: number; title: string; sections: number } }

/** How the tenant writes dates and money, sent by the server with each reply. */
export interface Formats { locale: string; currency: string; timeZone: string }

export type TeovoMessage = UIMessage<{ runId?: string; threadId?: string; formats?: Formats; stopped?: boolean; /** When it was sent or started (ISO); older messages have none. */ at?: string; /** Earlier versions of this reply (Try again keeps them), oldest first; `version` is where this one sits among them. */ earlier?: { parts: TeovoMessage['parts']; metadata?: Record<string, unknown> }[]; version?: number; /** 'app': the app started this reply (teovo.start), not the person. */ from?: 'app'; label?: string; /** This reply read outside text: it links only to the app's own site. */ outside?: boolean; /** No model wrote this reply: 'app' the app's own answer (`answer`), 'cache' one kept for the same question (`cache`). */ source?: 'app' | 'cache' }, TeovoData>

/** What the tenant asks of people before they chat (GET …/policy). */
export interface Policy { /** The assistant's name from the server's config. */ name?: string; /** The server's formats locale, e.g. 'en-IN'. */ locale?: string; notice?: string; noticeId?: string; pictures: boolean; /** The file types the server takes (its `attachments.types`). */ attachTypes?: string[]; /** Voice to text is set up on the server. */ voice?: boolean; /** Long-term memory is on (What I remember). */ memory?: boolean; /** The assistant can write reports. */ reports?: boolean; /** Views the server reads again while shown, with how often in seconds (their `refresh`). */ liveViews?: Record<string, number>; /** 'queue': a message sent mid-reply waits for the reply to end (the server's midReply). Default: it joins the reply. */ midReply?: 'join' | 'queue'; /** Readers this person may use. */ readers?: string[]; /** Replies are long runs: Stop goes to the server, and a reply still being written is read again on reload. */ longRuns?: boolean; /** Other sites a reply may link to (the server's `links.hosts`); none when left out. */ linkHosts?: string[] | '*'; /** Ways of answering this person may pick (the server's `modes`), in the app's order. */ modes?: ModeChoice[]; /** The mode used until they pick one (the server's default for them). */ mode?: string; /** Card kinds the server applies itself (its `cards` entries that aren't `inApp`): these never go to the app's onCard. */ serverCards?: string[] }

/** One way of answering in the panel's menu (the server's `modes`): its name, and the words shown for it. */
export interface ModeChoice { name: string; label: string; description?: string }

/** One limit and how much of it is used (GET …/allowance). */
export interface AllowanceItem { scope: 'user' | 'tenant'; unit: 'messages' | 'input_tokens' | 'output_tokens' | 'neurons'; period: 'day' | 'month'; limit: number; used: number }
