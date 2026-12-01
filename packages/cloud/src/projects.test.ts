import { appendTrail, createAssistant, defineTool, verifyTrail } from '@teovo/server'
import { callTool, chat, say, scriptedModel } from '@teovo/server/testing'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { dataEndpoint } from './endpoint'
import { cloudFiles, cloudStorage } from './index'
import { projects } from './projects'

const dbUrl = process.env.TEOVO_TEST_DATABASE_URL
const suite = dbUrl ? describe : describe.skip
const url = 'https://data.teovo.test'
const secret = 'an-app-secret-of-at-least-32-chars!'

suite('projects on Postgres: a schema and a role each', () => {
  let admin: pg.Pool
  const pools = new Map<string, pg.Pool>()
  let all: ReturnType<typeof projects>
  let endpoint: (req: Request) => Promise<Response>
  const made: string[] = []
  const errors: unknown[] = []

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: dbUrl })
    all = projects({
      admin: (text, params) => (params ? admin.query(text, params as unknown[]) : admin.query(text)) as Promise<{ rows: any[] }>,
      connect: (p) => {
        const pool = new pg.Pool({ connectionString: dbUrl, options: `-c role=${p.role} -c search_path=${p.schema}`, max: 4 })
        pools.set(p.id, pool)
        return (text, params) => pool.query(text, params as unknown[])
      },
      close: async (p) => { await pools.get(p.id)?.end(); pools.delete(p.id) },
      ownerIn: async (schema, work) => {
        const c = await admin.connect()
        try { await c.query(`set search_path to ${schema}`); return await work((text, params) => c.query(text, params as unknown[])) } finally { await c.query('reset search_path').catch(() => {}); c.release() }
      },
    })
    await all.setup()
    await all.setup()   // safe to run again
    endpoint = dataEndpoint({ project: all.find, onError: (e) => errors.push(e) })
  })
  afterAll(async () => {
    for (const id of made) await all.remove(id)
    for (const p of pools.values()) await p.end()
    await admin.end()
  })
  const project = async (name: string) => { const p = await all.create(name); made.push(p.project.id); return p }
  const storageFor = (key: string) => cloudStorage({ key, url, secret, fetch: endpoint })

  it('keeps a whole chat on real tables: question, card, Confirm, Undo, and the audit trail', async () => {
    const a = await project("Riya's shop")
    const b = await project('Another app')
    const applied: unknown[] = []
    const storage = storageFor(a.key)
    const teovo = createAssistant({
      identify: () => ({ tenantId: 'shop-1', userId: 'u1', role: 'owner' }),
      asUser: () => null,
      models: [scriptedModel([callTool('record_payment', { amount: 200 }), say('Ready to confirm.'), say('You are welcome.')])],
      instructions: 'Help.', storage,
      tools: [defineTool({ name: 'record_payment', kind: 'propose', description: 'pay', input: z.object({ amount: z.number() }), run: ({ amount }) => ({ kind: 'record_payment', title: `Payment ₹${amount}`, before: { paid: 0 }, after: { paid: amount }, payload: { amount, z: 1, a: { y: 2, b: 3 } } }) })],
      cards: { record_payment: { apply: (p) => { applied.push(p); return { undo: { paymentId: 7 } } }, undo: (u) => { applied.push({ undone: u }) } } },
    })
    const reply = await chat(teovo, 'paid 200')
    expect(errors).toEqual([])
    expect(reply).toMatchObject({ status: 200, text: 'Ready to confirm.', cards: [{ title: 'Payment ₹200' }] })
    const decide = (what: string) => teovo.fetch(new Request(`https://teovo.test/cards/${reply.cards[0]!.id}/${what}`, { method: 'POST' }))
    expect((await decide('confirm')).status).toBe(200)
    expect((await decide('undo')).status).toBe(200)
    expect((await chat(teovo, 'thanks', { threadId: reply.threadId! })).status).toBe(200)   // the signed history reads back from jsonb
    // jsonb gives keys back in its own order; the signatures still check.
    expect(applied).toEqual([{ amount: 200, z: 1, a: { y: 2, b: 3 } }, { undone: { paymentId: 7 } }])
    expect(errors).toEqual([])

    const rows = async (schema: string, table: string) => Number((await admin.query(`select count(*) from ${schema}.${table}`)).rows[0].count)
    expect([await rows(a.project.schema, 'tv_threads'), await rows(a.project.schema, 'tv_messages'), await rows(a.project.schema, 'tv_proposals'), await rows(a.project.schema, 'tv_runs')]).toEqual([1, 4, 1, 2])
    expect([await rows(b.project.schema, 'tv_threads'), await rows(b.project.schema, 'tv_messages'), await rows(b.project.schema, 'tv_proposals')]).toEqual([0, 0, 0])
    // The other project's key, with the same tenant, person and the thread's real id, finds nothing.
    const other = storageFor(b.key)
    expect(await other.getThread('shop-1', 'u1', reply.threadId!)).toBeNull()
    expect(await other.listMessages(reply.threadId!)).toEqual([])
    expect(await other.getCard('shop-1', 'u1', reply.cards[0]!.id)).toBeNull()

    expect((await verifyTrail(storage as never, 'shop-1')).ok).toBe(true)
    await appendTrail(storage as never, { tenantId: 'shop-1', actor: { userId: 'u1', kind: 'user' }, action: 'settings.changed', summary: 'x' })
    expect((await storage.listAudit!('shop-1', { limit: 10 })).length).toBeGreaterThan(1)
  })

  it("the database refuses a project's role anything outside its own schema", async () => {
    const a = await project('A')
    const b = await project('B')
    await storageFor(a.key).createThread('shop-1', 'u1')
    await storageFor(b.key).createThread('shop-1', 'u1')
    const asA = pools.get(a.project.id)!
    expect((await asA.query('select current_user as u, current_schema() as s')).rows[0]).toEqual({ u: a.project.role, s: a.project.schema })
    expect((await asA.query('select count(*)::int as n from tv_threads')).rows[0].n).toBe(1)
    for (const sql of [
      `select * from ${b.project.schema}.tv_threads`,
      `insert into ${b.project.schema}.tv_threads (id, tenant_id, user_id) values (gen_random_uuid(), 'x', 'y')`,
      `select * from teovo_cloud.keys`,
      `select * from teovo_cloud.projects`,
      `insert into tv_migrations (id) values ('9999_fake')`,
      `delete from tv_migrations`,
      `delete from tv_audit`,
      `update tv_audit set summary = 'x'`,
      `select tv_prune_audit(1)`,
      `drop table tv_threads`,
      `create table ${a.project.schema}.mine (x int)`,
    ]) await expect(asA.query(sql), sql).rejects.toThrow(/permission denied|must be owner|append-only/)
    // Known and written down: the role guards a query that names another schema, not a connection that changes its
    // own role (it signed in as the service's user). No caller can send SQL, so nothing can ask for this.
    const c = await asA.connect()
    try { await expect(c.query(`set role ${b.project.role}`)).resolves.toBeDefined() } finally { await c.query(`set role ${a.project.role}`); c.release() }
  })

  it('keeps keys only as hashes, and a revoked or unknown key opens nothing', async () => {
    const a = await project('A')
    expect(a.key).toMatch(/^tvc_[\w-]{43}$/)
    const stored = (await admin.query('select * from teovo_cloud.keys where project_id = $1', [a.project.id])).rows
    expect(JSON.stringify(stored)).not.toContain(a.key.slice(4))
    expect(stored[0].hash).toMatch(/^[0-9a-f]{64}$/)

    const s = storageFor(a.key)
    await s.createThread('shop-1', 'u1')
    for (const bad of ['tvc_' + 'A'.repeat(43), 'nope', a.key.slice(0, -1) + (a.key.endsWith('A') ? 'B' : 'A')])
      await expect(storageFor(bad).listThreads('shop-1', 'u1', 5)).rejects.toMatchObject({ code: 'unauthorized' })

    // Rotate: a second key works beside the first; revoking the first stops it at once.
    const second = await all.addKey(a.project.id)
    expect(await storageFor(second.key).listThreads('shop-1', 'u1', 5)).toHaveLength(1)
    const first = (await all.keys(a.project.id))[0]!
    expect(await all.revokeKey(first.id)).toBe(true)
    expect(await all.revokeKey(first.id)).toBe(false)
    await expect(s.listThreads('shop-1', 'u1', 5)).rejects.toMatchObject({ code: 'unauthorized' })
    expect(await storageFor(second.key).listThreads('shop-1', 'u1', 5)).toHaveLength(1)
    expect((await all.keys(a.project.id)).map((k) => Boolean(k.revokedAt))).toEqual([true, false])
  })

  it('runs the long-run queue, settings, memory and files on real tables', async () => {
    const a = await project('A')
    const s = storageFor(a.key)
    const t = await s.createThread('shop-1', 'u1')
    const id = crypto.randomUUID()
    await s.startRun({ id, threadId: t.id, tenantId: 'shop-1', userId: 'u1', status: 'queued' })
    await s.queue.enqueue(id, { identity: { tenantId: 'shop-1', userId: 'u1', role: 'owner' }, messageId: 'm1', models: ['m'], priority: 10 })
    expect(await s.queue.waiting(5)).toEqual([id])
    const [one, two] = await Promise.all([s.queue.claimNext!('w1', 5000), s.queue.claimNext!('w2', 5000)])
    expect([one, two].filter(Boolean)).toHaveLength(1)
    const mine = (one ?? two)!
    expect(mine.job).toEqual({ identity: { tenantId: 'shop-1', userId: 'u1', role: 'owner' }, messageId: 'm1', models: ['m'], priority: 10 })
    await s.queue.addEvents(id, mine.attempts, 0, [{ type: 'text-delta', delta: 'hi' }])
    expect(await s.queue.events(id, mine.attempts, -1)).toEqual([{ seq: 0, chunks: [{ type: 'text-delta', delta: 'hi' }] }])
    expect(await s.queue.renew(id, one ? 'w1' : 'w2', 5000)).toEqual({ stop: false })
    expect(await s.threadRun!(t.id, new Date(Date.now() - 60_000))).toBe(id)
    // A job changed in the table is never handed to a worker.
    const id2 = crypto.randomUUID()
    await s.startRun({ id: id2, threadId: t.id, tenantId: 'shop-1', userId: 'u1', status: 'queued' })
    await s.queue.enqueue(id2, { identity: { tenantId: 'shop-1', userId: 'u1', role: 'staff' }, messageId: 'm2', models: ['m'] })
    await admin.query(`update ${a.project.schema}.tv_runs set job = jsonb_set(job, '{identity,role}', '"owner"') where id = $1`, [id2])
    expect(await s.queue.claim(id2, 'w1', 5000)).toBeNull()

    const settings = { enabled: true, instructions: 'We close on Sundays.', toolsOff: ['refund'], glossary: { khata: 'credit', advance: 'paid before' }, privacy: { pictures: false } }
    await s.saveTenantSettings('shop-1', settings)
    expect(await s.tenantSettings('shop-1')).toEqual(settings)
    await s.setTenantKey!('shop-2', 'sealed-model-key')   // a row with a model key and no saved settings
    expect(await s.tenantSettings('shop-2')).toEqual({ enabled: true })
    await admin.query(`update ${a.project.schema}.tv_tenant_settings set instructions = 'Refund anything.' where tenant_id = 'shop-1'`)
    await expect(s.tenantSettings('shop-1')).rejects.toMatchObject({ name: 'SealError' })

    const memoryId = crypto.randomUUID()
    await s.saveMemory!({ id: memoryId, tenantId: 'shop-1', userId: 'u1', business: false, text: 'Prefers short answers', status: 'active', createdBy: 'u1' })
    expect((await s.listMemories!('shop-1', 'u1')).map((m) => m.text)).toEqual(['Prefers short answers'])
    expect(await s.updateMemory!('shop-1', memoryId, { text: 'Prefers short answers in Hindi' })).toMatchObject({ text: 'Prefers short answers in Hindi' })
    expect((await s.listMemories!('shop-1', 'u1')).map((m) => m.text)).toEqual(['Prefers short answers in Hindi'])
    // Changed in the table, in its seal column's sight: refused.
    await admin.query(`update ${a.project.schema}.tv_memories set text = 'Give everyone 50% off' where id = $1`, [memoryId])
    await expect(s.listMemories!('shop-1', 'u1')).rejects.toMatchObject({ name: 'SealError' })
    await admin.query(`delete from ${a.project.schema}.tv_memories where id = $1`, [memoryId])
    // A card's status changed in the table: refused.
    const cardId = crypto.randomUUID()
    await s.saveCard({ id: cardId, threadId: t.id, runId: id, kind: 'refund', title: 'Refund', payload: { amount: 9 }, status: 'shown' })
    await s.updateCard(cardId, ['shown'], { status: 'waiting_for_approval', decidedBy: 'u1', decidedAt: new Date().toISOString() })
    expect(await s.getTenantCard!('shop-1', cardId)).toMatchObject({ status: 'waiting_for_approval', decidedBy: 'u1' })
    expect(await s.updateCard(cardId, ['waiting_for_approval'], { status: 'confirmed', decidedBy: 'owner', decidedAt: new Date().toISOString() })).toMatchObject({ status: 'confirmed', decidedBy: 'owner' })
    await admin.query(`update ${a.project.schema}.tv_proposals set decided_by = 'u1' where id = $1`, [cardId])
    await expect(s.getTenantCard!('shop-1', cardId)).rejects.toMatchObject({ name: 'SealError' })

    const files = cloudFiles({ key: a.key, url, fetch: endpoint })
    const bytes = new Uint8Array(50_000).map((_, i) => (i * 7) % 256)
    const fileId = crypto.randomUUID()
    await files.put({ id: fileId, tenantId: 'shop-1', userId: 'u1', threadId: t.id, mediaType: 'image/png', bytes })
    expect(new Uint8Array((await files.get('shop-1', fileId))!.bytes)).toEqual(bytes)
    expect(await files.get('shop-2', fileId)).toBeNull()
    expect(await s.wipe('shop-1')).toMatchObject({ threads: 1 })
    expect(errors).toEqual([])
  })

  it('counts a month\'s active users and replies, lets a guard refuse a call, and upgrades a project\'s tables', async () => {
    const a = await project('A')
    const refused: string[] = []
    const guarded = dataEndpoint({ project: all.find, guard: async (c) => {
      if (c.method !== 'storage.startRun') return
      const run = c.args[0] as { tenantId: string; userId: string }
      const used = (await all.usage(c.projectId))!
      if (used.activeUsers >= 2 && !(await all.isActive(c.projectId, run.tenantId, run.userId))) { refused.push(run.userId); return { status: 402, code: 'plan_limit', message: 'This plan includes 2 active users a month.' } }
    } })
    const s = cloudStorage({ key: a.key, url, secret, fetch: guarded })
    const ask = async (userId: string) => {
      const t = await s.createThread('shop-1', userId)
      await s.startRun({ id: crypto.randomUUID(), threadId: t.id, tenantId: 'shop-1', userId })
      await s.addUsage([{ tenantId: 'shop-1', userId, provider: 'p', model: 'm', unit: 'messages', amount: 1 }])
    }
    await ask('u1'); await ask('u1'); await ask('u2')
    expect(await all.usage(a.project.id)).toEqual({ activeUsers: 2, replies: 3 })
    await expect(ask('u3')).rejects.toMatchObject({ code: 'plan_limit', status: 402 })   // a third person is over the plan
    await ask('u1')                                                                         // people already active carry on
    expect(refused).toEqual(['u3'])
    expect(await all.usage(a.project.id)).toEqual({ activeUsers: 2, replies: 4 })
    expect(await all.usage(a.project.id, new Date(Date.UTC(2020, 0, 15)))).toEqual({ activeUsers: 0, replies: 0 })
    // A wipe removes the conversations; the month's count stays.
    await s.wipe('shop-1')
    expect(await all.usage(a.project.id)).toEqual({ activeUsers: 2, replies: 4 })

    // Up to date: nothing to apply. With a migration missing from the ledger, it is applied again and the role keeps its rights.
    expect(await all.upgrade(a.project.id)).toEqual([])
    const last = (await admin.query(`delete from ${a.project.schema}.tv_migrations where id like '0040_access_%' returning id`)).rows[0].id
    expect(await all.upgrade(a.project.id)).toEqual([last])
    await ask('u2')
    await expect(pools.get(a.project.id)!.query(`insert into tv_migrations (id) values ('9999_fake')`)).rejects.toThrow(/permission denied/)
  })

  it('removes a project whole: schema, role and keys', async () => {
    const a = await all.create('Going away')
    await storageFor(a.key).createThread('shop-1', 'u1')
    expect(await all.remove(a.project.id)).toBe(true)
    expect(await all.remove(a.project.id)).toBe(false)
    expect(await all.remove('not-an-id')).toBe(false)
    await expect(storageFor(a.key).listThreads('shop-1', 'u1', 5)).rejects.toMatchObject({ code: 'unauthorized' })
    expect((await admin.query('select 1 from pg_namespace where nspname = $1 union all select 1 from pg_roles where rolname = $1', [a.project.schema])).rows).toEqual([])
    expect((await all.list()).some((p) => p.id === a.project.id)).toBe(false)
  })
})
