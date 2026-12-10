import { periodKey, type CardEvent, type CardPatch, type Memory, type Miss, type Report, type Storage, type StoredCard, type StoredFile, type Thread, type Totals, type Unit } from '@teovo/server'
import { auditOf, auditRow, claimed, runState, runSummary, stepRecord } from './postgres.js'
import type { UIMessage } from 'ai'

/**
 * The part of a supabase-js client Teovo uses. Pass a client made with the server's own key (service role): Teovo
 * scopes every call to one tenant and one user itself, and the tables are locked against the browser
 * (migrations with rls: 'server-only').
 */
export interface SupabaseLike {
  from(table: string): any
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>
}

const UUID = /^[0-9a-f-]{36}$/i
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
const thread = (r: any): Thread => ({
  id: r.id, tenantId: r.tenant_id, userId: r.user_id, title: r.title, createdAt: new Date(r.created_at).toISOString(),
  ...(r.summary && r.summary_upto ? { summary: { text: r.summary, upTo: r.summary_upto } } : {}),
  ...(r.pinned_at ? { pinned: true } : {}),
})

/** Throws with the API's message; Teovo turns it into "could not finish" for the user and logs it. */
async function ok<T = any>(q: PromiseLike<{ data: T; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await q
  if (error) throw new Error(`Teovo storage: ${error.message}`)
  return data
}

/**
 * Storage through Supabase's API, for apps whose server has no direct database connection (a Cloudflare Worker
 * using supabase-js). Same tables and behaviour as postgresStorage; run the migrations (npx teovo generate) first.
 */
export function supabaseStorage(db: SupabaseLike): Storage {
  /** What each run used, summed by unit. */
  async function usageOf(ids: string[]): Promise<Map<string, Totals>> {
    const out = new Map<string, Totals>()
    if (!ids.length) return out
    const rows = await ok(db.from('tv_usage').select('run_id, unit, amount').in('run_id', ids))
    for (const x of rows as any[]) {
      const t = out.get(x.run_id) ?? {}
      t[x.unit as Unit] = (t[x.unit as Unit] ?? 0) + Number(x.amount)
      out.set(x.run_id, t)
    }
    return out
  }
  // Pinned conversations, newest pin first: History lists them before the rest (the list functions don't know pins).
  async function pinnedOf(tenantId: string, userId: string): Promise<Thread[]> {
    const rows = await ok(db.from('tv_threads').select('*').eq('tenant_id', tenantId).eq('user_id', userId).is('archived_at', null)
      .not('pinned_at', 'is', null).order('pinned_at', { ascending: false }).limit(20))
    return rows.map(thread)
  }
  const pinnedFirst = (pinned: Thread[], rest: Thread[], limit: number) => {
    const at = new Map(rest.map((t) => [t.id, t.updatedAt]))
    const ids = new Set(pinned.map((t) => t.id))
    return [...pinned.map((t) => ({ ...t, updatedAt: at.get(t.id) ?? t.createdAt })), ...rest.filter((t) => !ids.has(t.id))].slice(0, limit)
  }
  return {
    async getThread(tenantId, userId, id) {
      if (!UUID.test(id)) return null
      const rows = await ok(db.from('tv_threads').select('*').eq('id', id).eq('tenant_id', tenantId).eq('user_id', userId).is('archived_at', null).limit(1))
      return rows[0] ? thread(rows[0]) : null
    },
    async createThread(tenantId, userId) {
      const rows = await ok(db.from('tv_threads').insert({ id: crypto.randomUUID(), tenant_id: tenantId, user_id: userId }).select('*'))
      return thread(rows[0])
    },
    async listThreads(tenantId, userId, limit) {
      const rows = (await ok(db.rpc('tv_list_threads', { p_tenant: tenantId, p_user: userId, p_limit: limit }))) as any[]
      return pinnedFirst(await pinnedOf(tenantId, userId), (rows ?? []).map((r) => ({ ...thread(r), updatedAt: new Date(r.updated_at).toISOString() })), limit)
    },
    async updateThread(tenantId, userId, id, patch) {
      if (!UUID.test(id)) return false
      const set: Record<string, unknown> = {}
      if (patch.title !== undefined) set.title = patch.title
      if (patch.pinned !== undefined) set.pinned_at = patch.pinned ? new Date().toISOString() : null
      if (!Object.keys(set).length) return true
      const rows = await ok(db.from('tv_threads').update(set).eq('id', id).eq('tenant_id', tenantId).eq('user_id', userId).is('archived_at', null).select('id'))
      return rows.length > 0
    },
    async searchThreads(tenantId, userId, q, limit) {
      const rows = (await ok(db.rpc('tv_search_threads', { p_tenant: tenantId, p_user: userId, p_query: q, p_limit: limit }))) as any[]
      const found = (rows ?? []).map((r) => ({ ...thread(r), updatedAt: new Date(r.updated_at).toISOString() }))
      const pinned = new Set((await pinnedOf(tenantId, userId)).map((t) => t.id))
      return [...found.filter((t) => pinned.has(t.id)).map((t) => ({ ...t, pinned: true })), ...found.filter((t) => !pinned.has(t.id))]
    },
    async setThreadTitle(id, title) {
      await ok(db.from('tv_threads').update({ title }).eq('id', id))
    },
    async setThreadSummary(id, s) {
      await ok(db.from('tv_threads').update({ summary: s.text, summary_upto: s.upTo }).eq('id', id))
    },
    async archiveThread(tenantId, userId, id) {
      if (!UUID.test(id)) return false
      const rows = await ok(db.from('tv_threads').update({ archived_at: new Date().toISOString() })
        .eq('id', id).eq('tenant_id', tenantId).eq('user_id', userId).is('archived_at', null).select('id'))
      return rows.length > 0
    },
    async listMessages(threadId) {
      const rows = await ok(db.from('tv_messages').select('id, role, parts, metadata').eq('thread_id', threadId).order('seq'))
      return rows.map((m: any) => ({ id: m.id, role: m.role, parts: m.parts, ...(m.metadata ? { metadata: m.metadata } : {}) }) as UIMessage)
    },
    async saveMessages(threadId, messages) {
      // One at a time, in order: the table numbers messages as they arrive (seq), and an update keeps its place.
      for (const m of messages) {
        await ok(db.from('tv_messages').upsert({ id: m.id, thread_id: threadId, role: m.role, parts: m.parts, metadata: m.metadata ?? null }, { onConflict: 'thread_id,id' }))
      }
    },
    async removeMessagesFrom(threadId, messageId) {
      const rows = await ok(db.from('tv_messages').select('seq').eq('thread_id', threadId).eq('id', messageId).limit(1))
      if (rows[0]) await ok(db.from('tv_messages').delete().eq('thread_id', threadId).gte('seq', rows[0].seq))
    },
    async saveCard(c) {
      await ok(db.from('tv_proposals').upsert({
        id: c.id, thread_id: c.threadId, run_id: c.runId, kind: c.kind, title: c.title, before: c.before ?? null, after: c.after ?? null,
        payload: c.payload ?? null, status: c.status, untrusted_sources: c.untrustedSources ?? null, fields: c.fields ?? null,
        items: c.items ?? null, version: c.version ?? null, lines: c.lines ?? null, record_version: c.recordVersion ?? null, source: c.source ?? null,
      }, { onConflict: 'id', ignoreDuplicates: true }))   // the same card saved twice keeps the first (and its decision)
    },
    async getTenantCard(tenantId, id) {
      if (!UUID.test(id)) return null
      const rows = await ok(db.from('tv_proposals').select('*, tv_threads!inner(tenant_id, user_id)').eq('id', id).eq('tv_threads.tenant_id', tenantId).limit(1))
      return rows[0] ? card(rows[0]) : null
    },
    async listWaitingCards(tenantId, limit) {
      const rows = await ok(db.from('tv_proposals').select('*, tv_threads!inner(tenant_id, user_id)').eq('status', 'waiting_for_approval')
        .eq('tv_threads.tenant_id', tenantId).order('decided_at', { ascending: false }).limit(limit))
      return rows.map((x: any) => ({ ...card(x), requestedBy: (x.decided_by ?? x.tv_threads?.user_id) as string }))
    },
    async getCard(tenantId, userId, id) {
      if (!UUID.test(id)) return null
      const rows = await ok(db.from('tv_proposals').select('*, tv_threads!inner(tenant_id, user_id)')
        .eq('id', id).eq('tv_threads.tenant_id', tenantId).eq('tv_threads.user_id', userId).limit(1))
      return rows[0] ? card(rows[0]) : null
    },
    async listCards(threadId) {
      return (await ok(db.from('tv_proposals').select('*').eq('thread_id', threadId).order('created_at'))).map(card)
    },
    async updateCard(id, from, patch) {
      // One request: the status check and the change happen in one statement, so two taps can't both win.
      const set: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(patch)) set[COLUMN[k as keyof CardPatch]] = v === undefined ? null : v
      const rows = await ok(db.from('tv_proposals').update(Object.keys(set).length ? set : { status: from[0] }).eq('id', id).in('status', from).select('*'))
      return rows[0] ? card(rows[0]) : null
    },
    async tenantSettings(tenantId) {
      const rows = await ok(db.from('tv_tenant_settings').select('*').eq('tenant_id', tenantId).limit(1))
      const row = rows[0]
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
      const rows = await ok(db.from('tv_tenant_settings').select('model_key').eq('tenant_id', tenantId).limit(1))
      return rows[0]?.model_key ?? null
    },
    async setTenantKey(tenantId, sealed) {
      // Update first, so a tenant's other settings stay as they are; insert only when it has no row yet.
      const rows = await ok(db.from('tv_tenant_settings').update({ model_key: sealed }).eq('tenant_id', tenantId).select('tenant_id'))
      if (!rows.length && sealed) await ok(db.from('tv_tenant_settings').insert({ tenant_id: tenantId, model_key: sealed }))
    },
    async saveTenantSettings(tenantId, s) {
      await ok(db.from('tv_tenant_settings').upsert({
        tenant_id: tenantId, enabled: s.enabled, instructions: s.instructions ?? null, glossary: s.glossary ?? null, tools_off: s.toolsOff ?? null, formats: s.formats ?? null,
        privacy: s.privacy ?? null, models_off: s.modelsOff ?? null, ...(s.changeLevels ? { change_levels: s.changeLevels } : {}),
      }, { onConflict: 'tenant_id' }))
      // Levels removed: cleared apart, so a database without migration 0033 still saves the rest.
      if (!s.changeLevels) await db.from('tv_tenant_settings').update({ change_levels: null }).eq('tenant_id', tenantId)
    },
    async startRun(r) {
      await ok(db.from('tv_runs').insert({ id: r.id, thread_id: r.threadId, tenant_id: r.tenantId, user_id: r.userId, model: r.model ?? null, prompt_version: r.promptVersion ?? null, ...(r.question ? { question: r.question } : {}), ...(r.status ? { status: r.status } : {}), ...(r.mode ? { mode: r.mode } : {}) }))
    },
    async finishRun(id, end) {
      await ok(db.from('tv_runs').update({ status: end.status, ...(end.model ? { model: end.model } : {}), error: end.error ?? null, finished_at: new Date().toISOString() }).eq('id', id))
    },
    async rateRun(tenantId, userId, runId, rating, note) {
      if (!UUID.test(runId)) return false
      const rows = await ok(db.from('tv_runs').update({ rating, rating_note: note ?? null, rated_at: new Date().toISOString() })
        .eq('id', runId).eq('tenant_id', tenantId).eq('user_id', userId).select('id'))
      return rows.length > 0
    },
    async saveStep(s) {
      await ok(db.from('tv_run_steps').insert({
        run_id: s.runId, seq: s.seq, type: s.type, tool_call_id: s.toolCallId ?? null, name: s.name, input: s.input ?? null, output: s.output ?? null,
        truncated: s.truncated, error: s.error ?? null, duration_ms: s.durationMs,
      }))
    },
    async listRuns(tenantId, f) {
      let q = db.from('tv_runs').select('*, thread:tv_threads(title)').eq('tenant_id', tenantId)
      if (f.userId) q = q.eq('user_id', f.userId)
      if (f.status) q = q.eq('status', f.status)
      if (f.rating) q = q.eq('rating', f.rating)
      if (f.before) q = q.lt('started_at', f.before)
      const rows = await ok(q.order('started_at', { ascending: false }).limit(f.limit))
      const usage = await usageOf(rows.map((x: any) => x.id))
      return rows.map((x: any) => runSummary({ ...x, title: x.thread?.title }, usage.get(x.id) ?? {}))
    },
    async getRun(tenantId, id) {
      if (!UUID.test(id)) return null
      const rows = await ok(db.from('tv_runs').select('*, thread:tv_threads(title)').eq('id', id).eq('tenant_id', tenantId).limit(1))
      if (!rows[0]) return null
      const steps = await ok(db.from('tv_run_steps').select('*').eq('run_id', id).order('seq', { ascending: true }).order('id', { ascending: true }))
      return { ...runSummary({ ...rows[0], title: rows[0].thread?.title }, (await usageOf([id])).get(id) ?? {}), steps: steps.map(stepRecord) }
    },
    async lastAudit(tenantId) {
      const rows = await ok(db.from('tv_audit').select('seq, hash').eq('tenant_id', tenantId).order('seq', { ascending: false }).limit(1))
      return rows[0] ? { seq: Number(rows[0].seq), hash: rows[0].hash as string } : null
    },
    async appendAudit(e) {
      const { error } = await db.from('tv_audit').insert(auditRow(e))
      if (!error) return true
      // Someone else took this seq first: the caller reads the new end and tries again.
      if ((error as { code?: string }).code === '23505' || /duplicate key/i.test(error.message)) return false
      throw new Error(`Teovo storage: ${error.message}`)
    },
    async listAudit(tenantId, o) {
      let q = db.from('tv_audit').select('*').eq('tenant_id', tenantId)
      if (o.beforeSeq !== undefined) q = q.lt('seq', o.beforeSeq)
      if (o.actorId) q = q.eq('actor_id', o.actorId)
      if (o.action) q = q.eq('action', o.action)
      return (await ok(q.order('seq', { ascending: false }).limit(o.limit))).map(auditOf)
    },
    async auditRange(tenantId, fromSeq, limit) {
      return (await ok(db.from('tv_audit').select('*').eq('tenant_id', tenantId).gte('seq', fromSeq).order('seq', { ascending: true }).limit(limit))).map(auditOf)
    },
    async eraseAudit(tenantId, actorId) {
      // Through the function: the table refuses every other change.
      return Number(await ok(db.rpc('tv_erase_audit', { p_tenant: tenantId, p_actor: actorId ?? null })))
    },
    queue: {
      async enqueue(id, job) { await ok(db.from('tv_runs').update({ job }).eq('id', id)) },
      async waiting(limit) {
        const rows = await ok(db.from('tv_runs').select('id').not('job', 'is', null)
          .or(`status.eq.queued,and(status.eq.running,lease_until.lt.${new Date().toISOString()})`).order('started_at', { ascending: true }).limit(limit))
        return (rows as any[]).map((x) => x.id as string)
      },
      async claim(id, worker, leaseMs) {
        // The API has no row locks: read the run, then change it only if its tries are still what was read. Every
        // claim raises them, so of many servers claiming at once exactly one matches.
        const now = new Date()
        const seen = (await ok(db.from('tv_runs').select('status, attempts, lease_until, job').eq('id', id).limit(1)))[0]
        if (!seen?.job || !(seen.status === 'queued' || (seen.status === 'running' && seen.lease_until && new Date(seen.lease_until) < now))) return null
        const rows = await ok(db.from('tv_runs').update({ status: 'running', worker, lease_until: new Date(now.getTime() + leaseMs).toISOString(), attempts: seen.attempts + 1 })
          .eq('id', id).eq('attempts', seen.attempts).in('status', ['queued', 'running']).select('*'))
        return rows[0] ? claimed(rows[0]) : null
      },
      async renew(id, worker, leaseMs) {
        const rows = await ok(db.from('tv_runs').update({ lease_until: new Date(Date.now() + leaseMs).toISOString() })
          .eq('id', id).eq('worker', worker).eq('status', 'running').select('stop_requested_at'))
        return rows[0] ? { stop: Boolean(rows[0].stop_requested_at) } : null
      },
      async release(id, worker) {
        await ok(db.from('tv_runs').update({ lease_until: new Date(Date.now() - 1000).toISOString(), worker: null }).eq('id', id).eq('worker', worker).eq('status', 'running'))
      },
      async requestStop(tenantId, id, userId) {
        if (!UUID.test(id)) return false
        const at = new Date().toISOString()
        const scope = (q: any) => (userId === undefined ? q : q.eq('user_id', userId)).eq('id', id).eq('tenant_id', tenantId)
        // One still queued stops at once; one running is told to, and stops at its next heartbeat.
        const queued = await ok(scope(db.from('tv_runs').update({ stop_requested_at: at, status: 'stopped', finished_at: at })).eq('status', 'queued').select('id'))
        if (queued.length) return true
        const running = await ok(scope(db.from('tv_runs').update({ stop_requested_at: at })).eq('status', 'running').select('id'))
        return running.length > 0
      },
      async state(id) {
        if (!UUID.test(id)) return null
        const rows = await ok(db.from('tv_runs').select('id, thread_id, tenant_id, user_id, status, attempts, job, lease_until').eq('id', id).limit(1))
        return rows[0] ? runState(rows[0]) : null
      },
      async active(threadId) {
        const rows = await ok(db.from('tv_runs').select('id').eq('thread_id', threadId).in('status', ['queued', 'running']).order('started_at', { ascending: false }).limit(1))
        return (rows[0]?.id as string | undefined) ?? null
      },
      async addEvents(runId, attempt, seq, chunks) {
        await ok(db.from('tv_run_events').upsert({ run_id: runId, attempt, seq, chunks }, { onConflict: 'run_id,attempt,seq', ignoreDuplicates: true }))
      },
      async events(runId, attempt, after) {
        const rows = await ok(db.from('tv_run_events').select('seq, chunks').eq('run_id', runId).eq('attempt', attempt).gt('seq', after).order('seq', { ascending: true }))
        return (rows as any[]).map((x) => ({ seq: x.seq as number, chunks: x.chunks as unknown[] }))
      },
    },
    async threadRun(threadId, since) {
      if (!UUID.test(threadId)) return null
      const rows = await ok(db.from('tv_runs').select('id').eq('thread_id', threadId).in('status', ['queued', 'running']).gt('started_at', since.toISOString()).order('started_at', { ascending: false }).limit(1))
      return (rows[0]?.id as string | undefined) ?? null
    },
    async runningRuns(tenantId, userId, since) {
      const { count, error } = await db.from('tv_runs').select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId).eq('user_id', userId).in('status', ['queued', 'running']).gt('started_at', since.toISOString())
      if (error) throw new Error(`Teovo storage: ${error.message}`)
      return count ?? 0
    },
    async addUsage(rows) {
      const day = periodKey('day')
      for (const u of rows) {
        await ok(db.from('tv_usage').insert({ tenant_id: u.tenantId, user_id: u.userId, run_id: u.runId ?? null, provider: u.provider, model: u.model, unit: u.unit, amount: u.amount }))
        await ok(db.rpc('tv_add_usage_daily', { p_tenant: u.tenantId, p_user: u.userId, p_day: day, p_unit: u.unit, p_amount: u.amount }))
      }
    },
    async usage(tenantId, userId, period) {
      const from = period === 'day' ? periodKey('day') : `${periodKey('month')}-01`
      const rows = await ok(db.from('tv_usage_daily').select('user_id, unit, amount').eq('tenant_id', tenantId).in('user_id', [userId, '']).gte('day', from))
      const user: Totals = {}, tenant: Totals = {}
      for (const r of rows) {
        const t = r.user_id === '' ? tenant : user
        t[r.unit as Unit] = (t[r.unit as Unit] ?? 0) + Number(r.amount)
      }
      return { user, tenant }
    },
    async addCardEvent(e) {
      await ok(db.from('tv_card_events').insert({ card_id: e.cardId, thread_id: e.threadId, tenant_id: e.tenantId, user_id: e.userId, kind: e.kind, title: e.title, event: e.event }))
    },
    async listCardEvents(tenantId, o) {
      let q = db.from('tv_card_events').select('*').eq('tenant_id', tenantId)
      if (o.userId) q = q.eq('user_id', o.userId)
      if (o.before) q = q.lt('at', o.before)
      const rows = await ok(q.order('at', { ascending: false }).order('id', { ascending: false }).limit(o.limit))
      return rows.map((x: any): CardEvent => ({ cardId: x.card_id, threadId: x.thread_id, tenantId: x.tenant_id, userId: x.user_id, kind: x.kind, title: x.title, event: x.event, at: iso(x.at) }))
    },
    async addMiss(m) {
      await ok(db.from('tv_misses').insert({ tenant_id: m.tenantId, user_id: m.userId, thread_id: m.threadId ?? null, run_id: m.runId ?? null, question: m.question, reason: m.reason }))
    },
    async dashboardRows(tenantId, since, limit) {
      const [runs, usage, events, misses] = await Promise.all([
        ok(db.from('tv_runs').select('id, user_id, status, started_at, question, rating, rating_note').eq('tenant_id', tenantId).gte('started_at', since).order('started_at', { ascending: false }).limit(limit + 1)),
        ok(db.from('tv_usage').select('model, unit, amount, created_at').eq('tenant_id', tenantId).gte('created_at', since).order('created_at', { ascending: false }).limit(limit * 10 + 1)),
        ok(db.from('tv_card_events').select('event').eq('tenant_id', tenantId).gte('at', since).limit(limit * 10)),
        ok(db.from('tv_misses').select('*').eq('tenant_id', tenantId).gte('at', since).order('at', { ascending: false }).limit(50)),
      ])
      return {
        runs: runs.slice(0, limit).map((r: any) => ({ id: r.id, userId: r.user_id, status: r.status, startedAt: iso(r.started_at)!, ...(r.question ? { question: r.question } : {}), ...(r.rating ? { rating: Number(r.rating) as 1 | -1 } : {}), ...(r.rating_note ? { ratingNote: r.rating_note } : {}) })),
        usage: usage.slice(0, limit * 10).map((u: any) => ({ model: u.model, unit: u.unit, amount: Number(u.amount), at: iso(u.created_at)! })),
        cardEvents: events.map((e: any) => ({ event: e.event })),
        misses: misses.map(missOf),
        truncated: runs.length > limit || usage.length > limit * 10,
      }
    },
    async listMisses(tenantId, o) {
      let q = db.from('tv_misses').select('*').eq('tenant_id', tenantId)
      if (o.before) q = q.lt('at', o.before)
      const rows = await ok(q.order('at', { ascending: false }).order('id', { ascending: false }).limit(o.limit))
      return rows.map(missOf)
    },
    async addSeenControls(r) {
      if (!r.labels.length) return
      const now = new Date().toISOString()
      await ok(db.from('tv_screen_controls').upsert(r.labels.map((label) => ({ tenant_id: r.tenantId, screen: r.screen, label, user_id: r.userId, record: r.record, seen_at: now })),
        { onConflict: 'tenant_id,screen,label,user_id,record' }))
    },
    async listSeenControls(tenantId) {
      // Counted here: PostgREST has no group by without a view. A tenant's map is a few thousand rows at most.
      const rows = await ok(db.from('tv_screen_controls').select('screen,label,user_id,record,first_at,seen_at').eq('tenant_id', tenantId).order('seen_at', { ascending: false }).limit(20_000))
      const out = new Map<string, { screen: string; label: string; who: Set<string>; recs: Set<string>; firstAt: string; lastAt: string; hidden: boolean }>()
      for (const x of rows as any[]) {
        const k = JSON.stringify([x.screen, x.label])
        const c = out.get(k) ?? { screen: x.screen, label: x.label, who: new Set<string>(), recs: new Set<string>(), firstAt: iso(x.first_at)!, lastAt: iso(x.seen_at)!, hidden: false }
        if (x.user_id === '') c.hidden = true
        else { c.who.add(x.user_id); if (x.record) c.recs.add(x.record) }
        if (iso(x.first_at)! < c.firstAt) c.firstAt = iso(x.first_at)!
        if (iso(x.seen_at)! > c.lastAt) c.lastAt = iso(x.seen_at)!
        out.set(k, c)
      }
      return [...out.values()].map(({ who, recs, ...c }) => ({ ...c, people: who.size, records: recs.size })).sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, 500)
    },
    async hideSeenControl(tenantId, { screen, label, hidden }) {
      if (hidden) await ok(db.from('tv_screen_controls').upsert({ tenant_id: tenantId, screen, label, user_id: '', record: '' }, { onConflict: 'tenant_id,screen,label,user_id,record', ignoreDuplicates: true }))
      else await ok(db.from('tv_screen_controls').delete().eq('tenant_id', tenantId).eq('screen', screen).eq('label', label).eq('user_id', ''))
    },
    async wipe(tenantId, userId) {
      const scope = (q: any) => (userId === undefined ? q.eq('tenant_id', tenantId) : q.eq('tenant_id', tenantId).eq('user_id', userId))
      // Picture rows first (they no longer go with their conversation); the server has already called the file
      // store's removeFor. Apps without the files feature have no tv_files table, which is fine.
      const pics = await scope(db.from('tv_files').delete()).select('id')
      if (pics.error && !/tv_files|schema cache|does not exist/i.test(pics.error.message)) throw new Error(`Teovo storage: ${pics.error.message}`)
      const gone = await ok(scope(db.from('tv_threads').delete()).select('id'))
      for (const t of ['tv_runs', 'tv_usage', 'tv_card_events', 'tv_misses']) await ok(scope(db.from(t).delete()))
      // Everything the person wrote or was offered, business memories they wrote included. Missing table: no memory yet.
      const rep = await scope(db.from('tv_reports').delete())
      if (rep.error && !/tv_reports|schema cache|does not exist/i.test(rep.error.message)) throw new Error(`Teovo storage: ${rep.error.message}`)
      const seen = await scope(db.from('tv_screen_controls').delete())
      if (seen.error && !/tv_screen_controls|schema cache|does not exist/i.test(seen.error.message)) throw new Error(`Teovo storage: ${seen.error.message}`)
      const mem = await scope(db.from('tv_memories').delete())
      if (mem.error && !/tv_memories|schema cache|does not exist/i.test(mem.error.message)) throw new Error(`Teovo storage: ${mem.error.message}`)
      return { threads: (gone as unknown[]).length, files: pics.error ? 0 : (pics.data as unknown[]).length }
    },
    async listMemories(tenantId, userId) {
      const rows = await ok(db.from('tv_memories').select('*').eq('tenant_id', tenantId).or(`user_id.eq.${JSON.stringify(userId)},and(business.eq.true,status.eq.active)`).order('created_at', { ascending: false }).limit(500))
      return rows.map(memoryRow)
    },
    async listBusinessMemories(tenantId) {
      const rows = await ok(db.from('tv_memories').select('*').eq('tenant_id', tenantId).eq('business', true).eq('status', 'active').order('created_at', { ascending: false }).limit(500))
      return rows.map(memoryRow)
    },
    async saveMemory(m) {
      await ok(db.from('tv_memories').upsert({
        id: m.id, tenant_id: m.tenantId, user_id: m.userId, business: m.business, text: m.text, status: m.status, created_by: m.createdBy,
        created_role: m.createdRole ?? null, outside: m.outside ?? null, thread_id: m.threadId ?? null, pinned: m.pinned === true, ...(m.createdAt ? { created_at: m.createdAt } : {}), updated_at: new Date().toISOString(),
        // Only when there is one: a database that hasn't run migration 0038 yet still saves.
        ...(m.seal ? { seal: m.seal } : {}),
      }, { onConflict: 'id' }))
    },
    async updateMemory(tenantId, id, patch) {
      if (!UUID.test(id)) return null
      const set: Record<string, unknown> = { updated_at: new Date().toISOString() }
      if (patch.text !== undefined) set.text = patch.text
      if (patch.status) set.status = patch.status
      if (patch.pinned !== undefined) set.pinned = patch.pinned
      if (patch.seal) set.seal = patch.seal
      const rows = await ok(db.from('tv_memories').update(set).eq('tenant_id', tenantId).eq('id', id).select('*'))
      return rows[0] ? memoryRow(rows[0]) : null
    },
    async deleteMemory(tenantId, id) {
      if (!UUID.test(id)) return null
      const rows = await ok(db.from('tv_memories').delete().eq('tenant_id', tenantId).eq('id', id).select('*'))
      return rows[0] ? memoryRow(rows[0]) : null
    },
    async saveReport(r) {
      await ok(db.from('tv_reports').insert({ id: r.id, first_id: r.firstId, version: r.version, tenant_id: r.tenantId, user_id: r.userId, thread_id: r.threadId, run_id: r.runId ?? null, title: r.title, sections: r.sections }))
    },
    async getReport(tenantId, userId, id) {
      if (!UUID.test(id)) return null
      const rows = await ok(db.from('tv_reports').select('*').eq('id', id).eq('tenant_id', tenantId).eq('user_id', userId).limit(1))
      return rows[0] ? reportRow(rows[0]) : null
    },
    async reportVersions(tenantId, userId, firstId) {
      if (!UUID.test(firstId)) return []
      const rows = await ok(db.from('tv_reports').select('*').eq('first_id', firstId).eq('tenant_id', tenantId).eq('user_id', userId).order('version', { ascending: true }))
      return rows.map(reportRow)
    },
    async usedMemories(tenantId, ids) {
      // Counted one by one (PostgREST can't add to a column): a few per reply at most.
      for (const id of ids.filter((i) => UUID.test(i)).slice(0, 20)) {
        const rows = await ok(db.from('tv_memories').select('uses').eq('tenant_id', tenantId).eq('id', id).limit(1))
        if (rows[0]) await ok(db.from('tv_memories').update({ uses: Number(rows[0].uses ?? 0) + 1, last_used_at: new Date().toISOString() }).eq('tenant_id', tenantId).eq('id', id))
      }
    },
    async budgets(tenantId, userId) {
      const rows = await ok(db.from('tv_budgets').select('user_id, unit, period, limit').eq('tenant_id', tenantId).in('user_id', [userId, '']))
      return rows.map((b: any) => ({ userId: b.user_id, unit: b.unit, period: b.period, limit: Number(b.limit) }))
    },
  }
}

/** The owner rows for pictures kept in Supabase Storage (supabaseFiles' index), in tv_files without the bytes. */
export function supabaseFileIndex(db: SupabaseLike) {
  return {
    async put(f: Omit<StoredFile, 'bytes'>) {
      await ok(db.from('tv_files').insert({ id: f.id, tenant_id: f.tenantId, user_id: f.userId, thread_id: f.threadId, media_type: f.mediaType, filename: f.filename ?? null, size: 0 }))
    },
    async get(tenantId: string, id: string): Promise<Omit<StoredFile, 'bytes'> | null> {
      if (!UUID.test(id)) return null
      const rows = await ok(db.from('tv_files').select('id, tenant_id, user_id, thread_id, media_type, filename, created_at').eq('id', id).eq('tenant_id', tenantId).limit(1))
      const r = rows[0]
      if (!r) return null
      return { id: r.id, tenantId: r.tenant_id, userId: r.user_id, threadId: r.thread_id, mediaType: r.media_type, ...(r.filename ? { filename: r.filename } : {}), createdAt: iso(r.created_at) }
    },
    async list(tenantId: string, userId?: string): Promise<Omit<StoredFile, 'bytes'>[]> {
      let q = db.from('tv_files').select('id, tenant_id, user_id, thread_id, media_type').eq('tenant_id', tenantId)
      if (userId !== undefined) q = q.eq('user_id', userId)
      const rows = await ok(q)
      return rows.map((r: any) => ({ id: r.id, tenantId: r.tenant_id, userId: r.user_id, threadId: r.thread_id, mediaType: r.media_type }))
    },
    async olderThan(before: Date, limit: number): Promise<Omit<StoredFile, 'bytes'>[]> {
      const rows = await ok(db.from('tv_files').select('id, tenant_id, user_id, thread_id, media_type').lt('created_at', before.toISOString()).order('created_at').limit(limit))
      return rows.map((r: any) => ({ id: r.id, tenantId: r.tenant_id, userId: r.user_id, threadId: r.thread_id, mediaType: r.media_type }))
    },
    async forget(ids: string[]): Promise<void> {
      if (ids.length) await ok(db.from('tv_files').delete().in('id', ids))
    },
  }
}

function memoryRow(r: any): Memory {
  return {
    id: r.id, tenantId: r.tenant_id, userId: r.user_id, business: r.business, text: r.text, status: r.status, createdBy: r.created_by,
    ...(r.created_role ? { createdRole: r.created_role } : {}), ...(r.outside?.length ? { outside: r.outside } : {}), ...(r.thread_id ? { threadId: r.thread_id } : {}),
    createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString(), uses: Number(r.uses ?? 0),
    ...(r.last_used_at ? { lastUsedAt: new Date(r.last_used_at).toISOString() } : {}), ...(r.pinned ? { pinned: true } : {}),
    ...(r.seal ? { seal: r.seal } : {}),
  }
}

function reportRow(r: any): Report {
  return {
    id: r.id, firstId: r.first_id, version: Number(r.version), tenantId: r.tenant_id, userId: r.user_id, threadId: r.thread_id,
    ...(r.run_id ? { runId: r.run_id } : {}), title: r.title, sections: r.sections, createdAt: new Date(r.created_at).toISOString(),
  }
}
