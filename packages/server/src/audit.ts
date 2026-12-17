// A check of an app's Teovo setup against docs/security.md: what it has turned off, and what it has probably
// forgotten. It reads the config only; it runs nothing. Call `teovo.audit()` in a test, or `npx teovo audit <module>`.
import type { AssistantConfig } from './assistant.js'
import { noClaimedChanges, noDeniedFeatures } from './checks.js'

export interface AuditFinding {
  /** 'risk': a guard is off or a change can't be taken back. 'check': probably fine, but worth a look. */
  level: 'risk' | 'check'
  /** A short, stable name, e.g. 'card-without-undo'. */
  rule: string
  /** What was found and what to do, in one or two sentences. */
  message: string
  /** The card kind or tool it is about, when it is about one. */
  subject?: string
  /** Why the app accepts this check (`auditAccepted`): it is still listed, but not as something to fix. */
  accepted?: string
}

// Words in a read tool's name or description that suggest it returns text people outside the app wrote.
const OUTSIDE_WORDS = /\b(notes?|messages?|comments?|reviews?|emails?|replies|reply|feedback|chats?|tickets?|descriptions?|bio|remarks?|whatsapp|sms|inbox)\b/i

export function auditConfig(config: AssistantConfig<any>): AuditFinding[] {
  const out: AuditFinding[] = []
  const add = (level: AuditFinding['level'], rule: string, message: string, subject?: string) => out.push({ level, rule, message, ...(subject ? { subject } : {}) })
  const cards = config.cards ?? {}

  for (const [kind, h] of Object.entries(cards)) {
    if ('inApp' in h) continue
    if (!h.undo && !h.restore && h.risk !== 'none') add('risk', 'card-without-undo', `Cards of kind "${kind}" can't be undone: give the applier undo (or snapshot and restore).`, kind)
    if (h.snapshot && !h.restore) add('risk', 'snapshot-without-restore', `Cards of kind "${kind}" save a snapshot but have no restore to put it back.`, kind)
    if (!h.describe) add('check', 'card-without-describe', `Cards of kind "${kind}" show what the tool wrote. Give the applier describe(payload) so the card is built from the payload apply gets, and shows exactly what will change.`, kind)
    if (!h.current) add('check', 'card-without-current', `Cards of kind "${kind}" have no current, so Confirm can't tell if the record changed since the card was made.`, kind)
    if (h.risk === 'low' && !h.undo && !h.restore) add('check', 'low-risk-without-undo', `Cards of kind "${kind}" are low risk but have no undo, so they always wait for Confirm.`, kind)
    if (h.risk === 'gated') {
      if (h.reach === 'outside') add('risk', 'gated-reaches-outside', `Cards of kind "${kind}" reach outside the app but are 'gated': after reading outside text they still go out without Confirm. Use 'low' or Confirm, unless apply really holds them for review.`, kind)
      else add('check', 'gated-change', `Cards of kind "${kind}" are 'gated': applied without Confirm even after outside text. Make sure apply holds the work for review when ctx.change.outside is set.`, kind)
    }
    if (h.risk === 'none') {
      add('check', 'harmless-change', `Cards of kind "${kind}" are 'none': done without Confirm even after outside text, with no Undo. Make sure they only add fresh results (a re-run, a refresh), change nothing people rely on, and cost little.`, kind)
      if (h.undo || h.restore) add('check', 'harmless-with-undo', `Cards of kind "${kind}" are 'none' but can be undone. If the change needs taking back, it isn't harmless: use 'low' (or 'gated').`, kind)
    }
    if (h.risk === 'low' && h.reach === 'outside') add('check', 'low-reaches-outside', `Cards of kind "${kind}" reach outside the app and are applied without Confirm when no outside text was read. Make sure Undo really takes them back.`, kind)
  }

  if (config.html) {
    add('check', 'model-written-html', 'html is on: the model draws with its own HTML and CSS in a frame with no scripts and no network (decision 0009). It can look like part of the app; make sure that is fine for what people do with the chat.')
  }

  if (config.cache?.share === 'tenant' || config.cache?.share === 'everyone') {
    add('check', 'shared-answers', `cache.share is '${config.cache.share}': an answer written with one person's access to data is given to ${config.cache.share === 'tenant' ? 'others in the tenant' : 'people in every tenant'} with the same role. Make sure everyone it reaches may see the same data (public facts, a help guide), and put whatever else an answer depends on in cache.key.`)
  }
  if (config.cache?.anyRole) {
    add('check', 'answers-across-roles', 'cache.anyRole is on: an answer written for one role is given to people of every role. Make sure every role has the same tools and sees the same data for the questions that get kept (an answer whose tools a role lacks is still never given to it), and put whatever else an answer depends on in cache.key.')
  }
  if (config.cache?.similar && !config.cache.similar.accept) {
    add('check', 'answers-by-meaning', 'cache.similar has no accept: a question that only reads like a kept one gets its answer. Embeddings put different questions asked the same way close together (another place, another year, another topic); add accept to check what must be the same.')
  }

  const proposes = config.tools.filter((t) => t.kind === 'propose')
  for (const t of proposes) {
    if (!(t.name in cards) && !config.forms) {
      add('check', 'propose-without-applier', `Propose tool "${t.name}" has no cards.${t.name} applier. Fine if its cards use another kind; otherwise Confirm has nothing to run.`, t.name)
    }
  }

  for (const t of config.tools.filter((x) => x.kind === 'read' && !x.browser)) {
    const marked = t.untrusted && (Array.isArray(t.untrusted) ? t.untrusted.length : Object.keys(t.untrusted).length)
    if (!marked && OUTSIDE_WORDS.test(`${t.name.replace(/_/g, ' ')} ${t.description}`)) {
      add('check', 'read-tool-may-return-outside-text', `Read tool "${t.name}" looks like it returns text others wrote. List those fields in its untrusted option (or wrap them with ctx.untrusted) so they can't give orders.`, t.name)
    }
  }
  for (const t of config.tools.filter((x) => x.browser && !x.browser.untrusted)) {
    add('check', 'browser-tool-trusted', `Browser tool "${t.name}" treats what the screen sends as the app's own words (trusted: true). Remove it if others can write what is open there.`, t.name)
  }

  // Memory: anyone in a tenant can write a rule every reply in it follows, unless the app says who may.
  const mem = config.memory === true ? {} : config.memory || null
  if (mem && mem.business !== false && !(typeof mem.business === 'object' && (mem.business.roles || mem.business.approval))) {
    add('check', 'business-memory-open', 'memory.business has no roles and no approval: anyone in a tenant can save a rule that every reply in it follows from then on. Set memory.business to { roles } or { approval }, or false, unless everyone who uses the app may set its rules.')
  }
  if (mem?.recall) add('check', 'recall-on', 'memory.recall is on: text from a person\'s earlier conversations reaches later replies (fenced as outside text). Make sure `teovo prune` or a wipe removes conversations when your privacy notice says they go.')

  if (config.links?.hosts === '*') add('risk', 'links-anywhere', 'links.hosts is \'*\': a reply can link anywhere, and a link can carry data out. List the hosts instead.')
  if (config.allowedOrigins === '*') add('risk', 'origins-anywhere', 'allowedOrigins is \'*\': pages on any site can send changes. Safe only if identify never reads cookies; list the origins instead.')
  if (config.signIns !== false && !config.trustProxy && !(config.signIns && config.signIns.key)) {
    add('check', 'sign-in-brake-off', 'The brake on failed sign-ins counts nothing: set trustProxy (or signIns.key) to say which header holds the real address.')
  }
  if (config.traces?.content === true) add('check', 'traces-with-content', 'traces.content is true: tool inputs and results, refused replies and rating notes leave the app for the trace collector. Make sure it may hold that data and that redact covers personal details.')
  if (!config.redact) add('check', 'no-redact', 'redact is not set: phone numbers, emails and other personal details in tool results reach the model and the run log.')
  const rl = typeof config.replyLimits === 'object' ? config.replyLimits : undefined
  if (rl?.cost !== undefined && !Object.keys(rl.prices ?? {}).length) add('check', 'reply-cost-without-prices', 'replyLimits.cost is set but replyLimits.prices is empty: every model counts as free, so the cost limit never stops a reply.')
  // A mode anyone may pick that costs far more per token than the default one (by the app's own price list).
  const modeNames = Object.keys(config.modes ?? {})
  const priceOf = (name: string) => { const m = config.modes![name]!.models?.[0] ?? config.models[0]; return m ? rl?.prices?.[m.modelId]?.output : undefined }
  const usual = modeNames.length ? priceOf(config.defaultMode ?? modeNames[0]!) : undefined
  for (const name of modeNames) {
    const price = priceOf(name)
    if (!config.modes![name]!.roles && usual && price && price >= usual * 4) {
      add('check', 'costly-mode-for-everyone', `Mode "${name}" runs on a model priced ${Math.round(price / usual)} times the default mode's, and anyone may pick it. Give it roles, or a replyLimits.cost of its own, unless every person may spend that.`, name)
    }
  }
  if (!config.limits) add('check', 'no-limits', 'limits are not set: one person or tenant can send as many messages as they like.')
  if (proposes.length && !(config.checks ?? []).some((c) => c === noClaimedChanges || c.name === noClaimedChanges.name)) {
    add('check', 'no-claimed-changes-check', 'There are propose tools but no noClaimedChanges check: a reply can say a change is done while its card still waits.')
  }
  // The usual reason every card says "after reading screen": a summary that counts as outside text as a whole.
  if (config.screen && !config.screenTrusted) {
    add('check', 'screen-untrusted', 'What `screen` returns counts as outside text, so every reply on a screen is marked as having read it: each card says "after reading screen" and none applies by itself. If only some of it is written outside the app (customer notes), wrap just that with ctx.untrusted and set screenTrusted: true; the mark then shows only when such text is on screen.')
  }
  if (config.screens?.length && !(config.checks ?? []).some((c) => c === noDeniedFeatures || c.name === noDeniedFeatures.name)) {
    add('check', 'no-denied-features-check', 'There is no noDeniedFeatures check: a reply can tell someone the app has no such feature when a screen has a button for it. Add noDeniedFeatures to checks.')
  }
  // Checks the app has looked at and accepts, with its reason: by rule, or by rule and subject ('rule:kind').
  for (const f of out) {
    const why = config.auditAccepted?.[f.subject ? `${f.rule}:${f.subject}` : f.rule] ?? config.auditAccepted?.[f.rule]
    if (f.level === 'check' && typeof why === 'string' && why.trim()) f.accepted = why.trim()
  }
  return out
}
