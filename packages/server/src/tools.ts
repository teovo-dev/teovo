import type { StoredFile } from './files.js'
import type { Schema } from 'ai'
import type { z } from 'zod'

/** Who is asking. The app's `identify` callback returns this; the kit never decides it. */
export interface Identity {
  tenantId: string
  userId: string
  role: string
}

/**
 * read:    looks something up and returns data to the model.
 * propose: prepares a change and returns a card for the user to confirm; nothing is written.
 * action:  offers the user a button (open a screen, run an app action); nothing is written.
 */
export type ToolKind = 'read' | 'propose' | 'action'

/** A change the user must confirm, shown as a card. */
export interface Proposal {
  kind: string
  title: string
  /** Values before and after the change, shown side by side on the card. */
  before?: Record<string, unknown>
  after?: Record<string, unknown>
  /** Everything the app needs to apply the change later. */
  payload: unknown
  /**
   * How the card shows the values: which fields, in this order, with labels and formats (money shows as ₹1,320.00,
   * dates as 26 Nov 2026). Omitted: every key of before/after, named from the key. Cards from a form get the form's.
   */
  fields?: CardField[]
  /** A change to many records in one card: each row's own before and after, shown as a list; confirmed and undone together. */
  items?: CardItem[]
  /**
   * The change in plain sentences, written by code, e.g. ['2 × Belgian 500 ml — ₹760', 'Paid by GPay']. Shown on the
   * card above any before/after values; use it when the change is easier to read as lines than as fields.
   */
  lines?: string[]
  /** Which version of the tool made it (set by Teovo from defineTool's version). */
  version?: number
}

export interface CardItem { label: string; before?: Record<string, unknown>; after?: Record<string, unknown> }

export interface CardField { key: string; label?: string; format?: 'text' | 'number' | 'money' | 'date' }

/** A link to a record an answer came from. */
export interface RecordLink { label: string; to: string }

/** A button under the reply. */
export interface Action {
  label: string
  action: string
  args?: Record<string, unknown>
}

export interface ToolContext<DB = unknown> {
  identity: Identity
  /** A database client acting as this user, from the app's `asUser` callback. */
  db: DB
  /**
   * In a card's apply: how it came to be applied. `outside`: sources of outside text read before the card was made
   * (hold the work for review when any are there); `atOnce`: applied by its level (risk), not by a person's Confirm.
   */
  change?: { outside: readonly string[]; atOnce: boolean; threadId?: string }
  /** Wrap text that came from outside the app (customer notes, screenshots, web pages). See untrusted.ts. */
  untrusted: (text: string, source: string) => string
  /**
   * With `spend` set: set more aside for this reply before costly work (e.g. a report), in the app's unit. False when
   * it can't be: then don't do the costly part, and say so. Undefined when the app has no spend rules.
   */
  reserve?: (amount: number, reason?: string) => Promise<boolean>
  /**
   * The pictures on the message this reply answers (only while chatting, and only when the assistant keeps files).
   * A propose tool can put an id in its card's payload, e.g. the bill a "save this expense" card came from.
   */
  files?: { id: string; mediaType: string; filename?: string }[]
  /** Read a picture this person shared, by id (from `files`). Null when it is missing, removed or someone else's. */
  file?: (id: string) => Promise<StoredFile | null>
  /**
   * In a tool's run, while chatting: send data to the app's own screen without the model reading it (a place's
   * outline for the map, a quiz's questions), and return only the short answer the model needs. The app gets it as
   * `shown` in useToolResult / onToolResult, with that call's result; a tool that then fails shows nothing. Plain
   * data, at most 200,000 characters of JSON; called twice, the last one counts. It goes to this person's browser as
   * it is: not hidden by `redact`, not kept with the conversation or in the run log, and gone when the conversation
   * is opened again (with long runs it sits in the reply's stored stream, which only this person can read, until old
   * runs are pruned). So send only what this person may see (read it through `ctx.db`). Nobody is watching a reply
   * the app started (teovo.start): what it shows is dropped.
   */
  show?: (data: unknown) => void
  /** While chatting: the reply this tool runs in (the run viewer's id; e.g. to key the app's own usage or credits). */
  runId?: string
  /** While chatting: the conversation. */
  threadId?: string
  /**
   * While chatting: aborted when the reply stops (the person pressed Stop, a limit was reached, its server let it
   * go). Pass it to long work (fetches, crawls) so it stops too.
   */
  signal?: AbortSignal
}

type ToolResult<K extends ToolKind> = K extends 'propose' ? Proposal : K extends 'action' ? Action : unknown

export interface TeovoTool<K extends ToolKind = ToolKind, I = any, DB = any> {
  name: string
  description: string
  kind: K
  /**
   * What the tool takes: a zod schema (checked before run), or a JSON schema wrapped with jsonSchema() from 'ai'
   * when the app already has its tools written that way (not checked here; check inside run).
   */
  input: z.ZodType<I> | Schema<I>
  /** Roles that may use this tool. Omitted: every role. A role not listed never sees the tool at all. */
  roles?: readonly string[]
  /**
   * For propose tools: bump it when the payload's shape changes. Each card remembers the version that made it, so
   * a card prepared before a deploy is migrated (or refused) by the applier instead of being applied wrongly.
   */
  version?: number
  /** What the chat shows while this tool runs, as a past-tense step, e.g. "Looked at the order". Default: "Using <name>". */
  label?: string
  /**
   * For read tools: the app's own pages for the records this result came from, shown under the answer as links
   * ("From: Order #142"). Up to 5 per reply. Paths are the app's own (they go to onAction as navigate).
   */
  links?: (output: any, input: I) => RecordLink[]
  /**
   * For read tools: fields of the result that hold text from outside the app (a customer's note, a supplier's
   * message, a review), at any depth. Each one is fenced as untrusted under its name (`{ notes: 'customer note' }`
   * names the source), so the model treats it as data and a card made after it is labelled and waits for Confirm.
   * The same as wrapping each value in `ctx.untrusted` yourself, but hard to forget. Case-insensitive.
   */
  untrusted?: readonly string[] | Record<string, string>
  run: (input: I, ctx: ToolContext<DB>) => Promise<ToolResult<K>> | ToolResult<K>
  /** Set by browserTool: this tool runs in the person's browser, not here. */
  browser?: BrowserToolSpec
}

export interface BrowserToolSpec {
  /** How long to wait for the browser's answer. Default 30 s. */
  timeoutMs: number
  /**
   * The name the answer is fenced under as outside text, so the model treats it as data and later cards wait for
   * Confirm. Unset only when the app said the screen's text is its own (browserTool `trusted: true`).
   */
  untrusted?: string
}

/** Fence the result's fields named in a tool's `untrusted` with `fence`, at any depth. Other values are left as they are. */
export function fenceFields(value: unknown, fields: TeovoTool['untrusted'], fence: (text: string, source: string) => string): unknown {
  if (!fields) return value
  const names = new Map(Array.isArray(fields) ? fields.map((f) => [f.toLowerCase(), f]) : Object.entries(fields).map(([k, v]) => [k.toLowerCase(), v]))
  const walk = (v: unknown, depth: number): unknown => {
    if (depth > 20) return v
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1))
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => {
        const source = names.get(k.toLowerCase())
        if (source === undefined || x === null || x === undefined) return [k, walk(x, depth + 1)]
        return [k, fence(typeof x === 'string' ? x : JSON.stringify(x), source.replace(/_/g, ' '))]
      }))
    }
    return v
  }
  return walk(value, 0)
}

/**
 * A refusal the app wrote itself, thrown from a tool: "No Search Console is connected for this site.", "That page is
 * not on this site." It reaches the model as it is and does not count as outside text, so an ordinary refusal
 * doesn't turn every later card into one that waits for Confirm. Only words the app wrote (and the tool's own input):
 * never text from records, customers, uploads or the web, which could give the model orders. Any other error thrown
 * from a tool is fenced as outside text.
 */
export class ToolError extends Error {
  override name = 'ToolError'
}

export function defineTool<K extends ToolKind, I, DB = any>(tool: TeovoTool<K, I, DB>): TeovoTool<K, I, DB> {
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(tool.name)) throw new Error(`Tool name "${tool.name}" must be lowercase letters, digits and underscores`)
  return tool
}

/**
 * A read tool that runs in the person's browser, on what is open there (a document in an editor, a drawing, a form
 * not saved yet): the screen registers it with useBrowserTool(name, fn) and the panel answers. The model sees it only
 * while a screen that has it is open. It reads; to change the document, return a proposal from a propose tool, or
 * make it an app-applied card (`inApp`).
 *
 * What the screen sends counts as outside text, like the screen summary: it reaches the model fenced, and cards made
 * later in the conversation are labelled and wait for Confirm. `untrusted` names where it came from on those cards
 * (default 'screen'). Set `trusted: true` only when what is open there never holds text written outside the app
 * (customers, uploads, the web); `teovo audit` then lists `browser-tool-trusted`. `timeoutMs` is how long to wait
 * for the screen's answer (default 30 s).
 */
export function browserTool<I>(t: { name: string; description: string; input: z.ZodType<I> | Schema<I>; label?: string; roles?: readonly string[]; timeoutMs?: number; untrusted?: string; trusted?: boolean }): TeovoTool<'read', I> {
  if (t.trusted && t.untrusted) throw new Error(`Browser tool "${t.name}": set trusted or untrusted, not both.`)
  return defineTool<'read', I>({
    name: t.name, kind: 'read', description: t.description, input: t.input, ...(t.label ? { label: t.label } : {}), ...(t.roles ? { roles: t.roles } : {}),
    browser: { timeoutMs: t.timeoutMs ?? 30_000, ...(t.trusted ? {} : { untrusted: t.untrusted || 'screen' }) },
    run: () => { throw new Error(`${t.name} runs in the browser`) },
  })
}

/** The tools this person may use. */
export function toolsFor(tools: readonly TeovoTool[], identity: Identity): TeovoTool[] {
  return tools.filter((t) => !t.roles || t.roles.includes(identity.role))
}
