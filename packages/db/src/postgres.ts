import { periodKey, type AuditEntry, type ClaimedRun, type RunState, type CardEvent, type CardPatch, type Memory, type Miss, type Report, type RunSummary, type StepRecord, type Storage, type StoredCard, type Thread, type Totals, type Unit } from '@teovo/server'
import type { UIMessage } from 'ai'
import type { Query } from './migrate.js'

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : undefined)
const missOf = (x: any): Miss => ({ tenantId: x.tenant_id, userId: x.user_id, ...(x.thread_id ? { threadId: x.thread_id } : {}), ...(x.run_id ? { runId: x.run_id } : {}), question: x.question, reason: x.reason, at: iso(x.at) })

const card = (r: any): StoredCard => {
  const c: StoredCard = { id: r.id, threadId: r.thread_id, runId: r.run_id, kind: r.kind, title: r.title, payload: r.payload, status: r.status, createdAt: iso(r.created_at) }
  if (r.before) c.before = r.before
  if (r.after) c.after = r.after
  if (r.decided_by) c.decidedBy = r.decided_by
  if (r.decided_at) c.decidedAt = iso(r.decided_at)
  if (r.reversible !== null && r.reversible !== undefined) c.reversible = r.reversible
  if (r.undo !== null && r.undo !== undefined) c.undo = r.undo
  if (r.undone_at) c.undoneAt = iso(r.undone_at)
  if (r.record_version) c.recordVersion = r.record_version
  if (r.untrusted_sources) c.untrustedSources = r.untrusted_sources
  if (r.source) c.source = r.source
  if (r.seal) c.seal = r.seal
  if (r.fields) c.fields = r.fields
  if (r.items) c.items = r.items
  if (r.lines) c.lines = r.lines
  if (r.version !== null && r.version !== undefined) c.version = r.version
  return c
}
const COLUMN: Record<keyof CardPatch, string> = { status: 'status', decidedBy: 'decided_by', decidedAt: 'decided_at', reversible: 'reversible', undo: 'undo', undoneAt: 'undone_at', recordVersion: 'record_version', seal: 'seal' }

/** A tv_runs row (with title and usage joined in) as the run viewer shows it. */
export const runSummary = (r: any, usage: Totals): RunSummary => ({
  id: r.id, threadId: r.thread_id, tenantId: r.tenant_id, userId: r.user_id, status: r.status, startedAt: iso(r.started_at)!,
  ...(r.model ? { model: r.model } : {}), ...(r.prompt_version ? { promptVersion: r.prompt_version } : {}), ...(r.mode ? { mode: r.mode } : {}), ...(r.question ? { question: r.question } : {}),
  ...(r.finished_at ? { finishedAt: iso(r.finished_at) } : {}), ...(r.error ? { error: r.error } : {}),
  ...(r.rating !== null && r.rating !== undefined ? { rating: Number(r.rating) as 1 | -1 } : {}), ...(r.rating_note ? { ratingNote: r.rating_note } : {}),
  title: r.title ?? null, usage,
})
export const stepRecord = (x: any): StepRecord => ({
  runId: x.run_id, seq: x.seq, type: x.type, name: x.name, truncated: x.truncated, durationMs: x.duration_ms ?? 0, at: iso(x.created_at),
  ...(x.tool_call_id ? { toolCallId: x.tool_call_id } : {}), ...(x.input !== null ? { input: x.input } : {}),
  ...(x.output !== null ? { output: x.output } : {}), ...(x.error ? { error: x.error } : {}),
})

/** A tv_audit row as an AuditEntry, exactly as it was hashed (absent fields stay absent). */
export const auditOf = (r: any): AuditEntry => ({
  tenantId: r.tenant_id, seq: Number(r.seq), at: r.at,
  actor: { userId: r.actor_id, kind: r.actor_kind, ...(r.actor_role !== null && r.actor_role !== undefined ? { role: r.actor_role } : {}) },
  action: r.action,
  ...(r.target_type !== null && r.target_type !== undefined ? { target: { type: r.target_type, id: r.target_id } } : {}),
  ...(r.thread_id !== null && r.thread_id !== undefined ? { threadId: r.thread_id } : {}),
  ...(r.run_id !== null && r.run_id !== undefined ? { runId: r.run_id } : {}),
  summary: r.summary,
  ...(r.details !== null && r.details !== undefined ? { details: r.details } : {}),
  ...(r.request !== null && r.request !== undefined ? { request: r.request } : {}),
  contentHash: r.content_hash, prevHash: r.prev_hash ?? null, hash: r.hash,
  ...(r.erased_at ? { erasedAt: iso(r.erased_at) } : {}),
})
/** An AuditEntry as a tv_audit row. */
export const auditRow = (e: AuditEntry): Record<string, unknown> => ({
  tenant_id: e.tenantId, seq: e.seq, at: e.at, actor_id: e.actor.userId, actor_kind: e.actor.kind, actor_role: e.actor.role ?? null,
  action: e.action, target_type: e.target?.type ?? null, target_id: e.target?.id ?? null, thread_id: e.threadId ?? null, run_id: e.runId ?? null,
  summary: e.summary, details: e.details ?? null, request: e.request ?? null, content_hash: e.contentHash, prev_hash: e.prevHash, hash: e.hash,
})
const AUDIT_COLUMNS = ['tenant_id', 'seq', 'at', 'actor_id', 'actor_kind', 'actor_role', 'action', 'target_type', 'target_id', 'thread_id', 'run_id', 'summary', 'details', 'request', 'content_hash', 'prev_hash', 'hash']

export const claimed = (r: any): ClaimedRun => ({ id: r.id, threadId: r.thread_id, tenantId: r.tenant_id, userId: r.user_id, attempts: r.attempts, job: r.job, stopRequested: Boolean(r.stop_requested_at) })
export const runState = (r: any): RunState => ({ id: r.id, threadId: r.thread_id, tenantId: r.tenant_id, userId: r.user_id, status: r.status, attempts: r.attempts, ...(r.job ? { job: r.job } : {}), ...(r.status === 'running' && r.lease_until ? { leaseUntil: new Date(r.lease_until).toISOString() } : {}) })

const thread = (r: any): Thread => ({
  id: r.id, tenantId: r.tenant_id, userId: r.user_id, title: r.title, createdAt: new Date(r.created_at).toISOString(),
  ...(r.summary && r.summary_upto ? { summary: { text: r.summary, upTo: r.summary_upto } } : {}),
  ...(r.pinned_at ? { pinned: true } : {}),
})

/**
 * Storage on Postgres through any query function (node-postgres Pool, a Drizzle/pg client, a Cloudflare
 * Hyperdrive client…). Run `migrate` first. Threads are only ever found by tenant and user together.
 */
export function postgresStorage(query: Query): Storage {
  /** What each run used, summed by unit. */
  async function usageOf(ids: string[]): Promise<Map<string, Totals>> {
    const out = new Map<string, Totals>()
    if (!ids.length) return out
    const r = await query('select run_id, unit, sum(amount)::float8 as amount from tv_usage where run_id = any($1::uuid[]) group by run_id, unit', [ids])
    for (const x of r.rows) out.set(x.run_id, { ...out.get(x.run_id), [x.unit as Unit]: Number(x.amount) })
    return out
  }
  return {
    async getThread(tenantId, userId, id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return null
      const r = await query('select * from tv_threads where id = $1 and tenant_id = $2 and user_id = $3 and archived_at is null', [id, tenantId, userId])
      return r.rows[0] ? thread(r.rows[0]) : null
    },
    async createThread(tenantId, userId) {
      const r = await query('insert into tv_threads (id, tenant_id, user_id) values ($1, $2, $3) returning *', [crypto.randomUUID(), tenantId, userId])
      return thread(r.rows[0])
    },
    async listThreads(tenantId, userId, limit) {
      const r = await query(
        `select t.*, coalesce((select max(m.created_at) from tv_messages m where m.thread_id = t.id), t.created_at) as updated_at
         from tv_threads t where t.tenant_id = $1 and t.user_id = $2 and t.archived_at is null
         order by t.pinned_at desc nulls last, updated_at desc limit $3`, [tenantId, userId, limit])
      return r.rows.map((row) => ({ ...thread(row), updatedAt: new Date(row.updated_at).toISOString() }))
    },
    async dashboardRows(tenantId, since, limit) {
      const [runs, usage, events, misses] = await Promise.all([
        query(`select id, user_id, status, started_at, question, rating, rating_note from tv_runs where tenant_id = $1 and started_at >= $2 order by started_at desc limit $3`, [tenantId, since, limit + 1]),
        query(`select model, unit, amount, created_at from tv_usage where tenant_id = $1 and created_at >= $2 order by created_at desc limit $3`, [tenantId, since, limit * 10 + 1]),
        query(`select event from tv_card_events where tenant_id = $1 and at >= $2`, [tenantId, since]),
        query(`select * from tv_misses where tenant_id = $1 and at >= $2 order by at desc limit 50`, [tenantId, since]),
      ])
      return {
        runs: runs.rows.slice(0, limit).map((r) => ({ id: r.id, userId: r.user_id, status: r.status, startedAt: iso(r.started_at)!, ...(r.question ? { question: r.question } : {}), ...(r.rating ? { rating: Number(r.rating) as 1 | -1 } : {}), ...(r.rating_note ? { ratingNote: r.rating_note } : {}) })),
        usage: usage.rows.slice(0, limit * 10).map((u) => ({ model: u.model, unit: u.unit, amount: Number(u.amount), at: iso(u.created_at)! })),
        cardEvents: events.rows.map((e) => ({ event: e.event })),
        misses: misses.rows.map(missOf),
        truncated: runs.rows.length > limit || usage.rows.length > limit * 10,
      }
    },
    async searchThreads(tenantId, userId, q, limit) {
      // Words only: text parts of the messages, not their JSON keys or tool data.
      const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`
      const r = await query(
        `select t.*, coalesce((select max(m.created_at) from tv_messages m where m.thread_id = t.id), t.created_at) as updated_at
         from tv_threads t where t.tenant_id = $1 and t.user_id = $2 and t.archived_at is null
           and (t.title ilike $3 or exists (select 1 from tv_messages m, jsonb_array_elements(m.parts) p
                where m.thread_id = t.id and p->>'type' = 'text' and p->>'text' ilike $3))
         order by t.pinned_at desc nulls last, updated_at desc limit $4`, [tenantId, userId, like, limit])
      return r.rows.map((row) => ({ ...thread(row), updatedAt: new Date(row.updated_at).toISOString() }))
    },
    async updateThread(tenantId, userId, id, patch) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return false
      const sets: string[] = [], args: unknown[] = [id, tenantId, userId]
      if (patch.title !== undefined) { args.push(patch.title); sets.push(`title = $${args.length}`) }
      if (patch.pinned !== undefined) sets.push(patch.pinned ? 'pinned_at = now()' : 'pinned_at = null')
      if (!sets.length) return true
      const r = await query(`update tv_threads set ${sets.join(', ')} where id = $1 and tenant_id = $2 and user_id = $3 and archived_at is null returning id`, args)
      return r.rows.length > 0
    },
    async setThreadTitle(id, title) {
      await query('update tv_threads set title = $2 where id = $1', [id, title])
    },
    async setThreadSummary(id, s) {
      await query('update tv_threads set summary = $2, summary_upto = $3 where id = $1', [id, s.text, s.upTo])
    },
    async archiveThread(tenantId, userId, id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return false
      const r = await query('update tv_threads set archived_at = now() where id = $1 and tenant_id = $2 and user_id = $3 and archived_at is null returning id', [id, tenantId, userId])
      return r.rows.length > 0
    },
    async listMessages(threadId) {
      const r = await query('select id, role, parts, metadata from tv_messages where thread_id = $1 order by seq', [threadId])
      return r.rows.map((m) => ({ id: m.id, role: m.role, parts: m.parts, ...(m.metadata ? { metadata: m.metadata } : {}) }) as UIMessage)
    },
    async saveMessages(threadId, messages) {
      for (const m of messages) {
        await query(
          `insert into tv_messages (id, thread_id, role, parts, metadata) values ($1, $2, $3, $4, $5)
           on conflict (thread_id, id) do update set parts = excluded.parts, metadata = excluded.metadata`,
          [m.id, threadId, m.role, JSON.stringify(m.parts), m.metadata === undefined ? null : JSON.stringify(m.metadata)])
      }
    },
    async removeMessagesFrom(threadId, messageId) {
      await query(`delete from tv_messages where thread_id = $1 and seq >= (select seq from tv_messages where thread_id = $1 and id = $2)`, [threadId, messageId])
    },
    async saveCard(c: StoredCard) {
      await query(
        `insert into tv_proposals (id, thread_id, run_id, kind, title, before, after, payload, status, untrusted_sources, fields, items, version, lines, record_version, source) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         on conflict (id) do nothing`,
        [c.id, c.threadId, c.runId, c.kind, c.title, json(c.before), json(c.after), json(c.payload), c.status, json(c.untrustedSources), json(c.fields), json(c.items), c.version ?? null, json(c.lines), c.recordVersion ?? null, c.source ?? null])
    },
    async getTenantCard(tenantId, id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return null
      const r = await query(`select p.* from tv_proposals p join tv_threads t on t.id = p.thread_id where p.id = $1 and t.tenant_id = $2`, [id, tenantId])
      return r.rows[0] ? card(r.rows[0]) : null
    },
    async listWaitingCards(tenantId, limit) {
      const r = await query(
        `select p.*, coalesce(p.decided_by, t.user_id) as requested_by from tv_proposals p join tv_threads t on t.id = p.thread_id
         where t.tenant_id = $1 and p.status = 'waiting_for_approval' order by p.decided_at desc nulls last limit $2`, [tenantId, limit])
      return r.rows.map((x) => ({ ...card(x), requestedBy: x.requested_by as string }))
    },
    async getCard(tenantId, userId, id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return null
      const r = await query(
        `select p.* from tv_proposals p join tv_threads t on t.id = p.thread_id where p.id = $1 and t.tenant_id = $2 and t.user_id = $3`, [id, tenantId, userId])
      return r.rows[0] ? card(r.rows[0]) : null
    },
    async listCards(threadId) {
      return (await query('select * from tv_proposals where thread_id = $1 order by created_at', [threadId])).rows.map(card)
    },
    async updateCard(id, from, patch) {
      // One statement: the status check and the change happen together, so two taps can't both win.
      const keys = Object.keys(patch) as (keyof CardPatch)[]
      const sets = keys.map((k, i) => `${COLUMN[k]} = $${i + 3}`)
      const values = keys.map((k) => (k === 'undo' ? json(patch.undo) : patch[k] ?? null))
      const r = await query(`update tv_proposals set ${sets.join(', ') || 'status = status'} where id = $1 and status = any($2) returning *`, [id, from, ...values])
      return r.rows[0] ? card(r.rows[0]) : null
    },
    async tenantSettings(tenantId) {
      const r = await query('select * from tv_tenant_settings where tenant_id = $1', [tenantId])
      const row = r.rows[0]
      if (!row) return null
      return {
        enabled: row.enabled,
        ...(row.instructions ? { instructions: row.instructions } : {}),
        ...(row.glossary ? { glossary: row.glossary } : {}),
        ...(row.tools_off ? { toolsOff: row.tools_off } : {}),
        ...(row.formats ? { formats: row.formats } : {}),
        ...(row.privacy ? { privacy: row.privacy } : {}),
        ...(row.models_off ? { modelsOff: row.models_off } : {}),
        ...(row.change_levels ? { changeLevels: row.change_levels } : {}),
      }
    },
    async tenantKey(tenantId) {
      return (await query('select model_key from tv_tenant_settings where tenant_id = $1', [tenantId])).rows[0]?.model_key ?? null
    },
    async setTenantKey(tenantId, sealed) {
      await query(`insert into tv_tenant_settings (tenant_id, model_key) values ($1, $2) on conflict (tenant_id) do update set model_key = excluded.model_key`, [tenantId, sealed])
    },
    async saveTenantSettings(tenantId, s) {
      await query(
        `insert into tv_tenant_settings (tenant_id, enabled, instructions, glossary, tools_off, formats, privacy, models_off) values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (tenant_id) do update set enabled = excluded.enabled, instructions = excluded.instructions, glossary = excluded.glossary, tools_off = excluded.tools_off,
           formats = excluded.formats, privacy = excluded.privacy, models_off = excluded.models_off`,
        [tenantId, s.enabled, s.instructions ?? null, json(s.glossary), json(s.toolsOff), json(s.formats), json(s.privacy), json(s.modelsOff)])
      // Written apart, so a database that hasn't run migration 0033 yet still saves the rest (with no levels set).
      if (s.changeLevels || (await query("select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'tv_tenant_settings' and column_name = 'change_levels'")).rows.length) {
        await query('update tv_tenant_settings set change_levels = $2 where tenant_id = $1', [tenantId, json(s.changeLevels)])
      }
    },
    async startRun(r) {
      // The mode column (0036) is named only for a run that has a mode, so apps without modes need no migration.
      await query(`insert into tv_runs (id, thread_id, tenant_id, user_id, model, prompt_version, question, status${r.mode ? ', mode' : ''}) values ($1, $2, $3, $4, $5, $6, $7, $8${r.mode ? ', $9' : ''})`,
        [r.id, r.threadId, r.tenantId, r.userId, r.model ?? null, r.promptVersion ?? null, r.question ?? null, r.status ?? 'running', ...(r.mode ? [r.mode] : [])])
    },
    async finishRun(id, end) {
      await query('update tv_runs set status = $2, model = coalesce($3, model), error = $4, finished_at = now() where id = $1', [id, end.status, end.model ?? null, end.error ?? null])
    },
    async rateRun(tenantId, userId, runId, rating, note) {
      if (!/^[0-9a-f-]{36}$/i.test(runId)) return false
      const r = await query('update tv_runs set rating = $4, rating_note = $5, rated_at = now() where id = $1 and tenant_id = $2 and user_id = $3 returning id', [runId, tenantId, userId, rating, note ?? null])
      return r.rows.length > 0
    },
    async saveStep(s) {
      await query(
        `insert into tv_run_steps (run_id, seq, type, tool_call_id, name, input, output, truncated, error, duration_ms) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [s.runId, s.seq, s.type, s.toolCallId ?? null, s.name, json(s.input), json(s.output), s.truncated, s.error ?? null, s.durationMs])
    },
    async listRuns(tenantId, f) {
      const r = await query(
        `select r.*, t.title from tv_runs r left join tv_threads t on t.id = r.thread_id
         where r.tenant_id = $1 and ($2::text is null or r.user_id = $2) and ($3::text is null or r.status = $3)
           and ($4::int is null or r.rating = $4) and ($5::timestamptz is null or r.started_at < $5)
         order by r.started_at desc limit $6`,
        [tenantId, f.userId ?? null, f.status ?? null, f.rating ?? null, f.before ?? null, f.limit])
      const usage = await usageOf(r.rows.map((x) => x.id))
      return r.rows.map((x) => runSummary(x, usage.get(x.id) ?? {}))
    },
    async getRun(tenantId, id) {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return null
      const r = await query('select r.*, t.title from tv_runs r left join tv_threads t on t.id = r.thread_id where r.id = $1 and r.tenant_id = $2', [id, tenantId])
      if (!r.rows[0]) return null
      const steps = await query('select * from tv_run_steps where run_id = $1 order by seq, id', [id])
      return { ...runSummary(r.rows[0], (await usageOf([id])).get(id) ?? {}), steps: steps.rows.map(stepRecord) }
    },
    async threadRun(threadId, since) {
      if (!/^[0-9a-f-]{36}$/i.test(threadId)) return null
      const r = await query(`select id from tv_runs where thread_id = $1 and status in ('queued', 'running') and started_at > $2 order by started_at desc limit 1`, [threadId, since.toISOString()])
      return (r.rows[0]?.id as string | undefined) ?? null
    },
    async runningRuns(tenantId, userId, since) {
      const r = await query(`select count(*)::int as n from tv_runs where tenant_id = $1 and user_id = $2 and status in ('queued', 'running') and started_at > $3`, [tenantId, userId, since.toISOString()])
      return r.rows[0].n as number
    },
    async addUsage(rows) {
      const day = periodKey('day')
      for (const u of rows) {
        await query('insert into tv_usage (tenant_id, user_id, run_id, provider, model, unit, amount) values ($1, $2, $3, $4, $5, $6, $7)',
          [u.tenantId, u.userId, u.runId ?? null, u.provider, u.model, u.unit, u.amount])
        // One running total per person and one for the whole tenant (user ''), so limit checks read one row.
        await query(
          `insert into tv_usage_daily (tenant_id, user_id, day, unit, amount) values ($1, $2, $3, $4, $5), ($1, '', $3, $4, $5)
           on conflict (tenant_id, user_id, day, unit) do update set amount = tv_usage_daily.amount + excluded.amount`,
          [u.tenantId, u.userId, day, u.unit, u.amount])
      }
    },
    async usage(tenantId, userId, period) {
      const from = period === 'day' ? periodKey('day') : `${periodKey('month')}-01`
      const r = await query(
        `select user_id, unit, sum(amount)::float8 as amount from tv_usage_daily
         where tenant_id = $1 and user_id in ($2, '') and day >= $3::date group by user_id, unit`, [tenantId, userId, from])
      const user: Totals = {}, tenant: Totals = {}
      for (const row of r.rows) (row.user_id === '' ? tenant : user)[row.unit as Unit] = Number(row.amount)
      return { user, tenant }
    },
    async addCardEvent(e) {
      await query('insert into tv_card_events (card_id, thread_id, tenant_id, user_id, kind, title, event) values ($1, $2, $3, $4, $5, $6, $7)',
        [e.cardId, e.threadId, e.tenantId, e.userId, e.kind, e.title, e.event])
    },
    async listCardEvents(tenantId, o) {
      const r = await query(
        `select * from tv_card_events where tenant_id = $1 and ($2::text is null or user_id = $2) and ($3::timestamptz is null or at < $3) order by at desc, id desc limit $4`,
        [tenantId, o.userId ?? null, o.before ?? null, o.limit])
      return r.rows.map((x): CardEvent => ({ cardId: x.card_id, threadId: x.thread_id, tenantId: x.tenant_id, userId: x.user_id, kind: x.kind, title: x.title, event: x.event, at: iso(x.at) }))
    },
    async addMiss(m) {
      await query('insert into tv_misses (tenant_id, user_id, thread_id, run_id, question, reason) values ($1, $2, $3, $4, $5, $6)',
        [m.tenantId, m.userId, m.threadId ?? null, m.runId ?? null, m.question, m.reason])
    },
    async listMisses(tenantId, o) {
      const r = await query(`select * from tv_misses where tenant_id = $1 and ($2::timestamptz is null or at < $2) order by at desc, id desc limit $3`, [tenantId, o.before ?? null, o.limit])
      return r.rows.map(missOf)
    },
    async addSeenControls(r) {
      if (!r.labels.length) return
      await query(`insert into tv_screen_controls (tenant_id, screen, label, user_id, record)
        select $1, $2, l, $3, $4 from unnest($5::text[]) as l
        on conflict (tenant_id, screen, label, user_id, record) do update set seen_at = now()`, [r.tenantId, r.screen, r.userId, r.record, r.labels])
    },
    async listSeenControls(tenantId) {
      const r = await query(`select screen, label,
          count(distinct user_id) filter (where user_id <> '')::int as people,
          count(distinct record) filter (where user_id <> '' and record <> '')::int as records,
          min(first_at) as first_at, max(seen_at) as last_at, bool_or(user_id = '') as hidden
        from tv_screen_controls where tenant_id = $1 group by screen, label order by max(seen_at) desc limit 500`, [tenantId])
      return r.rows.map((x) => ({ screen: x.screen, label: x.label, people: x.people, records: x.records, firstAt: iso(x.first_at)!, lastAt: iso(x.last_at)!, hidden: x.hidden }))
    },
    async hideSeenControl(tenantId, { screen, label, hidden }) {
      if (hidden) await query(`insert into tv_screen_controls (tenant_id, screen, label, user_id, record) values ($1, $2, $3, '', '') on conflict do nothing`, [tenantId, screen, label])
      else await query(`delete from tv_screen_controls where tenant_id = $1 and screen = $2 and label = $3 and user_id = ''`, [tenantId, screen, label])
    },
    async wipe(tenantId, userId) {
      const who = userId === undefined ? 'tenant_id = $1' : 'tenant_id = $1 and user_id = $2'
      const args = userId === undefined ? [tenantId] : [tenantId, userId]
      // Threads take their messages, cards, runs (and run steps) with them (on delete cascade).
      // Picture rows go here (they no longer go with their conversation); the server calls the file store's removeFor
      // first, so pictures kept elsewhere go too. The audit trail stays: the server erases its summaries instead.
      const hasFiles = (await query(`select to_regclass('tv_files') is not null as ok`)).rows[0].ok as boolean
      const files = hasFiles ? (await query(`delete from tv_files where ${who} returning id`, args)).rows.length : 0
      const t = await query(`delete from tv_threads where ${who} returning id`, args)
      await query(`delete from tv_runs where ${who}`, args)
      await query(`delete from tv_usage where ${who}`, args)
      await query(`delete from tv_card_events where ${who}`, args)
      await query(`delete from tv_misses where ${who}`, args)
      // Everything the person wrote or was offered, business memories they wrote included (it is their data).
      const hasMemories = (await query(`select to_regclass('tv_memories') is not null as ok`)).rows[0].ok as boolean
      if (hasMemories) await query(`delete from tv_memories where ${who}`, args)
      if ((await query(`select to_regclass('tv_reports') is not null as ok`)).rows[0].ok) await query(`delete from tv_reports where ${who}`, args)
      if ((await query(`select to_regclass('tv_screen_controls') is not null as ok`)).rows[0].ok) await query(`delete from tv_screen_controls where ${who}`, args)
      return { threads: t.rows.length, files }
    },
    async listMemories(tenantId, userId) {
      const r = await query(`select * from tv_memories where tenant_id = $1 and (user_id = $2 or (business and status = 'active')) order by created_at desc limit 500`, [tenantId, userId])
      return r.rows.map(memory)
    },
    async listBusinessMemories(tenantId) {
      const r = await query(`select * from tv_memories where tenant_id = $1 and business and status = 'active' order by created_at desc limit 500`, [tenantId])
      return r.rows.map(memory)
    },
    async saveMemory(m) {
      // The seal column (migration 0038) is written only when there is one to write, so a database that hasn't run it yet still saves.
      const more = [...(m.createdAt ? [['created_at', m.createdAt] as const] : []), ...(m.seal ? [['seal', m.seal] as const] : [])]
      await query(`insert into tv_memories (id, tenant_id, user_id, business, text, status, created_by, created_role, outside, thread_id, pinned${more.map(([c]) => `, ${c}`).join('')})
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11${more.map((_, i) => `, $${i + 12}`).join('')})
        on conflict (id) do update set text = excluded.text, status = excluded.status, pinned = excluded.pinned, updated_at = now()${m.seal ? ', seal = excluded.seal' : ''}`,
      [m.id, m.tenantId, m.userId, m.business, m.text, m.status, m.createdBy, m.createdRole ?? null, json(m.outside), m.threadId ?? null, m.pinned === true, ...more.map(([, v]) => v)])
    },
    async updateMemory(tenantId, id, patch) {
      if (!UUID_RE.test(id)) return null
      const r = await query(`update tv_memories set text = coalesce($3, text), status = coalesce($4, status), pinned = coalesce($5, pinned)${patch.seal ? ', seal = $6' : ''}, updated_at = now() where tenant_id = $1 and id = $2 returning *`,
        [tenantId, id, patch.text ?? null, patch.status ?? null, patch.pinned ?? null, ...(patch.seal ? [patch.seal] : [])])
      return r.rows[0] ? memory(r.rows[0]) : null
    },
    async deleteMemory(tenantId, id) {
      if (!UUID_RE.test(id)) return null
      const r = await query('delete from tv_memories where tenant_id = $1 and id = $2 returning *', [tenantId, id])
      return r.rows[0] ? memory(r.rows[0]) : null
    },
    async saveReport(r) {
      await query(`insert into tv_reports (id, first_id, version, tenant_id, user_id, thread_id, run_id, title, sections) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [r.id, r.firstId, r.version, r.tenantId, r.userId, r.threadId, r.runId ?? null, r.title, JSON.stringify(r.sections)])
    },
    async getReport(tenantId, userId, id) {
      if (!UUID_RE.test(id)) return null
      const r = await query('select * from tv_reports where id = $1 and tenant_id = $2 and user_id = $3', [id, tenantId, userId])
      return r.rows[0] ? report(r.rows[0]) : null
    },
    async reportVersions(tenantId, userId, firstId) {
      if (!UUID_RE.test(firstId)) return []
      const r = await query('select * from tv_reports where first_id = $1 and tenant_id = $2 and user_id = $3 order by version', [firstId, tenantId, userId])
      return r.rows.map(report)
    },
    async usedMemories(tenantId, ids) {
      const ok = ids.filter((i) => UUID_RE.test(i))
      if (ok.length) await query('update tv_memories set uses = uses + 1, last_used_at = now() where tenant_id = $1 and id = any($2::uuid[])', [tenantId, ok])
    },
    async lastAudit(tenantId) {
      const r = await query('select seq, hash from tv_audit where tenant_id = $1 order by seq desc limit 1', [tenantId])
      return r.rows[0] ? { seq: Number(r.rows[0].seq), hash: r.rows[0].hash as string } : null
    },
    async appendAudit(e) {
      const row = auditRow(e)
      const values = AUDIT_COLUMNS.map((k) => (k === 'details' || k === 'request' ? json(row[k] ?? undefined) : row[k]))
      const r = await query(`insert into tv_audit (${AUDIT_COLUMNS.join(', ')}) values (${AUDIT_COLUMNS.map((_, i) => `$${i + 1}`).join(', ')})
        on conflict (tenant_id, seq) do nothing returning seq`, values)
      return r.rows.length > 0
    },
    async listAudit(tenantId, o) {
      const r = await query(
        `select * from tv_audit where tenant_id = $1 and ($2::bigint is null or seq < $2) and ($3::text is null or actor_id = $3) and ($4::text is null or action = $4)
         order by seq desc limit $5`, [tenantId, o.beforeSeq ?? null, o.actorId ?? null, o.action ?? null, o.limit])
      return r.rows.map(auditOf)
    },
    async auditRange(tenantId, fromSeq, limit) {
      const r = await query('select * from tv_audit where tenant_id = $1 and seq >= $2 order by seq limit $3', [tenantId, fromSeq, limit])
      return r.rows.map(auditOf)
    },
    async eraseAudit(tenantId, actorId) {
      // Through the function: the table refuses every other change.
      return Number((await query('select tv_erase_audit($1, $2) as n', [tenantId, actorId ?? null])).rows[0].n)
    },
    queue: {
      async enqueue(id, job) { await query('update tv_runs set job = $2 where id = $1', [id, json(job)]) },
      async waiting(limit) {
        const r = await query(`select id from tv_runs where job is not null and (status = 'queued' or (status = 'running' and lease_until < now())) order by started_at limit $1`, [limit])
        return r.rows.map((x) => x.id as string)
      },
      async claim(id, worker, leaseMs) {
        // One statement, so of many servers claiming at once exactly one changes the row.
        const r = await query(
          `update tv_runs set status = 'running', worker = $2, lease_until = now() + $3 * interval '1 millisecond', attempts = attempts + 1
           where id = $1 and job is not null and (status = 'queued' or (status = 'running' and lease_until < now())) returning *`, [id, worker, leaseMs])
        return r.rows[0] ? claimed(r.rows[0]) : null
      },
      async claimNext(worker, leaseMs) {
        // SKIP LOCKED: many servers claiming at once each get a different run, none waits on another's row.
        const r = await query(
          `update tv_runs set status = 'running', worker = $1, lease_until = now() + $2 * interval '1 millisecond', attempts = attempts + 1
           where id = (select id from tv_runs where job is not null and status in ('queued', 'running') and (status = 'queued' or lease_until < now())
             order by coalesce((job->>'priority')::int, 0) desc, started_at limit 1 for update skip locked)
           returning *`, [worker, leaseMs])
        return r.rows[0] ? claimed(r.rows[0]) : null
      },
      async renew(id, worker, leaseMs) {
        const r = await query(`update tv_runs set lease_until = now() + $3 * interval '1 millisecond' where id = $1 and worker = $2 and status = 'running' returning stop_requested_at`, [id, worker, leaseMs])
        return r.rows[0] ? { stop: Boolean(r.rows[0].stop_requested_at) } : null
      },
      async release(id, worker) {
        await query(`update tv_runs set lease_until = now() - interval '1 second', worker = null where id = $1 and worker = $2 and status = 'running'`, [id, worker])
      },
      async requestStop(tenantId, id, userId) {
        if (!/^[0-9a-f-]{36}$/i.test(id)) return false
        const r = await query(
          `update tv_runs set stop_requested_at = now(),
             status = case when status = 'queued' then 'stopped' else status end, finished_at = case when status = 'queued' then now() else finished_at end
           where id = $1 and tenant_id = $2 and ($3::text is null or user_id = $3) and status in ('queued', 'running') returning id`, [id, tenantId, userId ?? null])
        return r.rows.length > 0
      },
      async state(id) {
        if (!/^[0-9a-f-]{36}$/i.test(id)) return null
        const r = await query('select id, thread_id, tenant_id, user_id, status, attempts, job, lease_until from tv_runs where id = $1', [id])
        return r.rows[0] ? runState(r.rows[0]) : null
      },
      async active(threadId) {
        const r = await query(`select id from tv_runs where thread_id = $1 and status in ('queued', 'running') order by started_at desc limit 1`, [threadId])
        return (r.rows[0]?.id as string | undefined) ?? null
      },
      async addEvents(runId, attempt, seq, chunks) {
        await query('insert into tv_run_events (run_id, attempt, seq, chunks) values ($1, $2, $3, $4) on conflict do nothing', [runId, attempt, seq, JSON.stringify(chunks)])
      },
      async events(runId, attempt, after) {
        const r = await query('select seq, chunks from tv_run_events where run_id = $1 and attempt = $2 and seq > $3 order by seq', [runId, attempt, after])
        return r.rows.map((x) => ({ seq: x.seq as number, chunks: x.chunks as unknown[] }))
      },
    },
    async budgets(tenantId, userId) {
      const r = await query(`select user_id, unit, period, "limit"::float8 as "limit" from tv_budgets where tenant_id = $1 and user_id in ($2, '')`, [tenantId, userId])
      return r.rows.map((b) => ({ userId: b.user_id, unit: b.unit, period: b.period, limit: Number(b.limit) }))
    },
  }
}

const json = (v: unknown) => (v === undefined ? null : JSON.stringify(v))

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isoOf = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : undefined)
function memory(r: any): Memory {
  return {
    id: r.id, tenantId: r.tenant_id, userId: r.user_id, business: r.business, text: r.text, status: r.status, createdBy: r.created_by,
    ...(r.created_role ? { createdRole: r.created_role } : {}), ...(r.outside?.length ? { outside: r.outside } : {}), ...(r.thread_id ? { threadId: r.thread_id } : {}),
    createdAt: isoOf(r.created_at)!, updatedAt: isoOf(r.updated_at)!, uses: Number(r.uses ?? 0), ...(r.last_used_at ? { lastUsedAt: isoOf(r.last_used_at)! } : {}),
    ...(r.pinned ? { pinned: true } : {}),
    ...(r.seal ? { seal: r.seal } : {}),
  }
}

function report(r: any): Report {
  return {
    id: r.id, firstId: r.first_id, version: Number(r.version), tenantId: r.tenant_id, userId: r.user_id, threadId: r.thread_id,
    ...(r.run_id ? { runId: r.run_id } : {}), title: r.title, sections: r.sections, createdAt: isoOf(r.created_at)!,
  }
}
