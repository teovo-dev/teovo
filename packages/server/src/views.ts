import { z } from 'zod'
import type { Proposal, ToolContext } from './tools.js'

/**
 * A view the model can show inside its reply: it calls the `show` tool with the view's name and data, the data is
 * checked against `data`, and the panel draws it. The model never writes HTML, and a view never writes: a form's
 * submit becomes a card the user confirms, like any other change.
 */
export interface TeovoView<D = any, DB = any> {
  name: string
  /** When the model should use it. */
  description: string
  data: z.ZodType<D>
  /**
   * Live views: read the view's data again, as the person, so a view shown earlier stays current (a work item that was
   * queued is now done). Gets the data as shown (it came from the model: use it only to find the records, e.g. by id)
   * and returns it as it is now, checked against `data`. The panel calls it every `refreshSeconds` while the view is
   * on screen, and when the tab comes back; the conversation keeps the latest.
   */
  refresh?: (data: D, ctx: ToolContext<DB>) => D | Promise<D>
  /** How often a live view is read again, in seconds. Default 30. */
  refreshSeconds?: number
  /**
   * Whether showing this view answers the question. Default true: a reply that shows it may end without words. Set
   * `false` for a view that only supports the answer (an illustration, a photo kept beside the words): it is drawn the
   * same, but if the model ends with no words and nothing that answers was shown, it is still asked to answer in words.
   */
  answers?: boolean
}

export function defineView<D>(view: TeovoView<D>): TeovoView<D> {
  if (!/^[a-z][a-z0-9_]{0,39}$/.test(view.name)) throw new Error(`View name "${view.name}" must be lowercase letters, digits and underscores`)
  return view
}

const cell = z.union([z.string(), z.number(), z.boolean(), z.null()])

/** Told with every view that shows numbers. A person's "show amounts in lakhs" is how they are written, not the data. */
const RAW = ' Numbers exactly as the tools gave them, money in whole currency units (880 for ₹880, 120000 for ₹1.2 lakh): ' +
  'never divide them into lakhs, thousands or crores, even when the person asked to see amounts that way. The screen writes them in their format.'

/** Money has at most 2 decimal places: 0.0315 is ₹3,150 divided into lakhs, not an amount. */
const isMoney = (v: unknown) => typeof v !== 'number' || Math.abs(v * 100 - Math.round(v * 100)) < 1e-6
const SCALED = 'A money value has more than 2 decimal places, so it was divided (into lakhs or thousands, say). Give money exactly as the tools returned it, in whole currency units.'

export const choicesView = defineView({
  name: 'choices',
  description: 'Ask the user to pick one option when the request is unclear, e.g. which of two customers named Riya. Their pick comes back as their next message.',
  data: z.object({ question: z.string().max(200), options: z.array(z.object({ label: z.string().max(80) })).min(2).max(6) }),
})

export const tableView = defineView({
  name: 'table',
  description: 'Show rows the user may want to scan or sort, e.g. unpaid orders. Use the keys of each row as column keys. Give money columns format "money" with plain numbers, and dates as YYYY-MM-DD with format "date".' + RAW + ' ' +
    'When the user wants to do one thing to several of the rows (mark these paid, remind these customers), add `pick` with one of the app\'s pick kinds: they tick the rows and get one card.',
  data: z.object({
    title: z.string().max(120).optional(),
    columns: z.array(z.object({ key: z.string(), label: z.string().max(40), format: z.enum(['text', 'number', 'money', 'date']).optional() })).min(1).max(8),
    rows: z.array(z.record(z.string(), cell)).max(50),
    /** Tick boxes on the rows; the ticked ones become one card through the app's pick of this kind. */
    pick: z.object({ kind: z.string() }).optional(),
  }).refine((d) => d.rows.every((r) => d.columns.every((c) => c.format !== 'money' || isMoney(r[c.key]))), { message: SCALED }),
})

export const recordView = defineView({
  name: 'record',
  description: 'Show one record, e.g. an order with its items, total and status.' + RAW,
  data: z.object({ title: z.string().max(120), fields: z.array(z.object({ label: z.string().max(40), value: cell, format: z.enum(['text', 'number', 'money', 'date']).optional() })).min(1).max(20) })
    .refine((d) => d.fields.every((f) => f.format !== 'money' || isMoney(f.value)), { message: SCALED }),
})

export const formView = defineView({
  name: 'form',
  description: 'Show a filled-in form for the user to correct before it becomes a change to confirm, e.g. a new expense. `submit` must be one of the app\'s form kinds.',
  data: z.object({
    title: z.string().max(120),
    fields: z.array(z.object({
      name: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), label: z.string().max(40),
      type: z.enum(['text', 'number', 'date', 'select']).default('text'),
      value: z.union([z.string(), z.number(), z.null()]).optional(),
      options: z.array(z.string().max(60)).max(20).optional(),
      required: z.boolean().optional(),
    })).min(1).max(12),
    submit: z.object({ kind: z.string(), label: z.string().max(30).optional() }),
  }),
})

export const chartView = defineView({
  name: 'chart',
  description: 'Show how numbers change over time or compare across a few things, e.g. sales per day this week (line) or sales per product (bar). ' +
    'One row per point, in order; `x` is the row key for the labels (dates as YYYY-MM-DD with format "date"); `series` are the number keys, at most 3, ' +
    'money with format "money" and plain numbers. Use a table instead when the user needs exact values for many rows.' + RAW,
  data: z.object({
    title: z.string().max(120).optional(),
    type: z.enum(['bar', 'line']),
    x: z.object({ key: z.string(), label: z.string().max(40).optional(), format: z.enum(['text', 'date']).optional() }),
    series: z.array(z.object({ key: z.string(), label: z.string().max(40), format: z.enum(['number', 'money']).optional() })).min(1).max(3),
    rows: z.array(z.record(z.string(), cell)).min(1).max(60),
  }).refine((d) => d.rows.every((r) => d.series.every((s) => r[s.key] === null || r[s.key] === undefined || typeof r[s.key] === 'number')), {
    message: 'Every series value must be a plain number (or null)',
  }).refine((d) => d.rows.every((r) => d.series.every((s) => s.format !== 'money' || isMoney(r[s.key]))), { message: SCALED }),
})

export const tilesView = defineView({
  name: 'tiles',
  description: 'Show 1 to 4 key numbers as tiles, e.g. sales this week, orders, money to collect. Give money as plain numbers with format "money"; ' +
    '`change` is the percent change on the period before (12.5 for up 12.5%, -4 for down 4%). For a quick summary; use a table for many values.' + RAW,
  data: z.object({
    title: z.string().max(120).optional(),
    tiles: z.array(z.object({
      label: z.string().max(40),
      value: z.union([z.number(), z.string().max(40)]),
      format: z.enum(['number', 'money', 'percent', 'text']).optional(),
      change: z.number().optional(),
      note: z.string().max(60).optional(),
    })).min(1).max(4),
  }).refine((d) => d.tiles.every((t) => t.format !== 'money' || isMoney(t.value)), { message: SCALED }),
})

/** Every built-in view, the form included: `views: builtinViews`, or add your own with `[...builtinViews, myView]`. */
export const builtinViews: readonly TeovoView[] = [choicesView, tableView, recordView, formView, chartView, tilesView]

/**
 * What an assistant shows with no `views` option: the built-in views that only show what a reply already has (choices,
 * table, record, chart, tiles), plus the form when the app gives `forms` handlers (a form with none can't be shown).
 * `false` turns them all off; an array is used as given.
 */
export function viewsFor(views: readonly TeovoView[] | false | undefined, forms?: Record<string, unknown>): readonly TeovoView[] {
  if (views === false) return []
  if (views) return views
  return forms && Object.keys(forms).length ? builtinViews : builtinViews.filter((v) => v.name !== 'form')
}

/** Turns a submitted form into the card the user confirms. Keyed by the form's `submit.kind`. Throw to refuse with a sentence. */
export type FormHandler<DB = any> = (values: Record<string, string | number | null>, ctx: ToolContext<DB>) => Promise<Proposal> | Proposal

/**
 * A form kind with the fields it needs. The model is told these names and a form missing one is refused, so the
 * handler gets `vendor` and not whatever the model thought of calling it.
 */
export interface FormSpec<DB = any> {
  /** Field names the form must include, e.g. ['amount', 'vendor', 'date']. */
  fields: readonly string[]
  /** One line on what the form is for, shown to the model. */
  description?: string
  /** Roles that may use this form. Others never hear of it, can't send it, and can't confirm its cards. Default: every role. */
  roles?: readonly string[]
  handle: FormHandler<DB>
}

export const formHandler = <DB>(f: FormHandler<DB> | FormSpec<DB>): FormHandler<DB> => (typeof f === 'function' ? f : f.handle)

/**
 * A tick list: the model shows a table with `pick: { kind }`, the person ticks rows, and the ticked rows' ids become
 * one card. The handler gets only the ids (the values of `key` in the ticked rows) and reads the records itself, so
 * nothing the model wrote in the table goes into the change.
 */
export interface PickSpec<DB = any> {
  /** What it does, shown to the model, e.g. 'mark several orders as paid'. */
  description: string
  /** Roles that may use this tick list. Others never hear of it, can't send it, and can't confirm its cards. Default: every role. */
  roles?: readonly string[]
  /** The row field that names each record, e.g. 'no' for orders. Every row must have it, and the table must show it as a column. */
  key: string
  /** Make the card for the ticked records. Throw an Error with a sentence to refuse (e.g. one is already paid). */
  handle: (ids: (string | number)[], ctx: ToolContext<DB>) => Promise<Proposal> | Proposal
  /** The most rows one card takes. Default 50. */
  max?: number
  /**
   * The button under the list, e.g. 'Prepare payments'. Written by the app, never by the model, and it should not say
   * the change is done: pressing it only prepares a card. Default 'Continue'.
   */
  label?: string
}

/** What the model is told about the tick lists it may show. */
export function picksText(picks: Record<string, PickSpec>): string {
  const list = Object.entries(picks)
  if (!list.length) return ''
  return `\n\nTick lists: to let the user pick several rows for one change, call show_table with pick: { kind }, give every row its key field, and show the key as a column. Kinds: ${list.map(([k, p]) => `${k} (${p.description}; key "${p.key}")`).join('; ')}.`
}

/** Sentence for the model when a form misses a required field, else null. */
export function missingFields(f: FormHandler | FormSpec, form: { fields: { name: string }[] }): string | null {
  if (typeof f === 'function') return null
  const have = new Set(form.fields.map((x) => x.name))
  const missing = f.fields.filter((n) => !have.has(n))
  return missing.length ? `This form must have fields named exactly: ${f.fields.join(', ')}. Missing: ${missing.join(', ')}.` : null
}

/** What the model is told about the forms it may show. */
export function formsText(forms: Record<string, FormHandler | FormSpec>): string {
  const lines = Object.entries(forms).map(([kind, f]) => (typeof f === 'function'
    ? `- ${kind}`
    : `- ${kind}: fields ${f.fields.join(', ')}${f.description ? ` (${f.description})` : ''}`))
  return lines.length ? `\n\nForms you can show with show_form (submit.kind, then the field names to use):\n${lines.join('\n')}` : ''
}

/**
 * VIEWS_RULE for the views an assistant actually has: it names only the built-in views that are on, so the model is
 * never told to call show_table in an app without it (Gemini ends in silence when it tries a tool it wasn't given).
 * With every built-in view on it is VIEWS_RULE word for word. With none (views off, or only the app's own views, which
 * carry their own descriptions) only the line about [hidden] values is left.
 */
export function viewsRule(views: readonly TeovoView[]): string {
  const has = new Set(views.map((v) => v.name))
  const hidden = 'Leave out values shown as [hidden]: they were kept from you on purpose.'
  const kinds = (['table', 'record', 'chart', 'form', 'choices'] as const).filter((k) => has.has(k))
  if (!kinds.length && !has.has('tiles')) return hidden
  const named = kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} or ${kinds[kinds.length - 1]}` : kinds[0]
  const out = [`When you show a view${named ? ` (a ${named})` : ''}, the user sees it: do not repeat its contents in your text, ` +
    'add at most one short, complete sentence (never a heading or a line ending in a colon). Do not show a view of a change you proposed; the card already shows it.']
  if (has.has('choices')) out.push('After show_choices, stop and wait for the user to pick.')
  const calls = [
    has.has('table') ? 'When the answer is a list of rows, call show_table' : '',
    has.has('record') ? `${has.has('table') ? 'for' : 'For'} one item (an order, a customer), call show_record` : '',
    has.has('chart') ? `${has.has('table') || has.has('record') ? 'for' : 'For'} a trend or a comparison the user wants to see at a glance, call show_chart` : '',
  ].filter(Boolean)
  out.push(`What a tool returns is seen only by you: the user sees data only when you show it.${calls.length ? ` ${calls.join('; ')}.` : ''}` +
    `${has.has('table') ? ' Never write "here are", "below" or "the list" without having shown a view in this reply.' : ''}`)
  out.push(hidden)
  return out.join(' ')
}

/** How the model should use views; added to the prompt when views are on. */
export const VIEWS_RULE = 'When you show a view (a table, record, chart, form or choices), the user sees it: do not repeat its contents in your text, ' +
  'add at most one short, complete sentence (never a heading or a line ending in a colon). Do not show a view of a change you proposed; the card already shows it. ' +
  'After show_choices, stop and wait for the user to pick. ' +
  'What a tool returns is seen only by you: the user sees data only when you show it. When the answer is a list of rows, ' +
  'call show_table; for one item (an order, a customer), call show_record; for a trend or a comparison the user wants to see at a glance, call show_chart. Never write "here are", "below" or "the list" without having shown a view in this reply. ' +
  'Leave out values shown as [hidden]: they were kept from you on purpose.'

export type FormData = z.infer<typeof formView.data>

/** Check submitted values against the form the model showed. Returns cleaned values or a sentence for the user. */
export function checkForm(form: FormData, raw: unknown): { values: Record<string, string | number | null> } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Send the form values.' }
  const given = raw as Record<string, unknown>
  const values: Record<string, string | number | null> = {}
  for (const f of form.fields) {
    const v = given[f.name]
    const empty = v === undefined || v === null || v === ''
    if (empty) {
      if (f.required) return { error: `${f.label} is required.` }
      values[f.name] = null
      continue
    }
    if (f.type === 'number') {
      const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''))
      if (!Number.isFinite(n)) return { error: `${f.label} must be a number.` }
      values[f.name] = n
    } else if (f.type === 'date') {
      if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) return { error: `${f.label} must be a date.` }
      values[f.name] = v
    } else if (f.type === 'select') {
      if (typeof v !== 'string' || !(f.options ?? []).includes(v)) return { error: `Pick one of the options for ${f.label}.` }
      values[f.name] = v
    } else {
      if (typeof v !== 'string') return { error: `${f.label} must be text.` }
      values[f.name] = v.slice(0, 500)
    }
  }
  return { values }
}
