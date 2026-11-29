import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant, type AssistantConfig } from './assistant'
import { memoryStorage } from './storage'
import { callTool, chat, say, scriptedModel, type Step } from './testing'
import { defineTool, type Identity } from './tools'

const nisha: Identity = { tenantId: 'shop', userId: 'nisha', role: 'owner' }

async function until(check: () => boolean | Promise<boolean>, ms = 3000) {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 5))
  }
}

type Job = { runId: string; priority: number; again: boolean }

/**
 * An app with its own job queue: enqueue only records the job; the test plays the queue's worker, calling runQueued
 * when it chooses (`deliver`), as pg-boss or BullMQ would.
 */
function app(steps: Step[], extra: Partial<AssistantConfig['runs']> = {}, slow?: Promise<void>, top: Partial<AssistantConfig> = {}) {
  const storage = memoryStorage()
  const jobs: Job[] = []
  const model = scriptedModel(steps, { modelId: 'gemini-test' })
  const teovo = createAssistant({
    identify: () => nisha, asUser: () => null, instructions: 'Help.', storage, models: [model],
    tools: [defineTool({ name: 'add_up', kind: 'read', description: 'Adds up', input: z.object({}), run: async () => { await slow; return { total: 250 } } })],
    runs: { heartbeatMs: 10, pollMs: 10, flushMs: 5, asUser: () => null, enqueue: (j) => { jobs.push(j) }, ...extra },
    ...top,
  })
  return { teovo, storage, model, jobs }
}

describe("replies on the app's own queue", () => {
  it('queues the reply with the app (a person waiting goes first), runs nothing itself, and the app\'s job runs it', async () => {
    const a = app([say('Riya owes ₹880.')])
    const reply = chat(a.teovo, 'who owes?')
    await until(() => a.jobs.length === 1)
    expect(a.jobs[0]).toMatchObject({ priority: 10, again: false })
    await new Promise((r) => setTimeout(r, 50))
    expect(a.model.doStreamCalls).toHaveLength(0)   // nothing runs until the app's queue says so
    expect(await a.teovo.runQueued(a.jobs[0]!.runId)).toEqual({ status: 'done' })
    expect((await reply).text).toBe('Riya owes ₹880.')   // the person's stream got it
  })

  it('a job delivered twice runs the reply once', async () => {
    const a = app([say('Once.')])
    const reply = chat(a.teovo, 'hi')
    await until(() => a.jobs.length === 1)
    const id = a.jobs[0]!.runId
    const [one, two] = await Promise.all([a.teovo.runQueued(id), a.teovo.runQueued(id)])
    expect([one.status, two.status].sort()).toEqual(['done', 'skipped'])
    expect(await a.teovo.runQueued(id)).toEqual({ status: 'skipped' })
    expect(a.model.doStreamCalls).toHaveLength(1)
    await reply
  })

  it('a reply the app started goes in at priority 0', async () => {
    const a = app([say('Morning check done.')])
    const started = a.teovo.start({ identity: nisha, text: 'Morning check', label: 'Morning check', db: null, wait: false })
    await until(() => a.jobs.length === 1)
    expect(a.jobs[0]).toMatchObject({ priority: 0 })
    await started
  })

  it('a reply whose worker died is handed back to the queue by sweep, and carried on from there', async () => {
    let open!: () => void
    const slow = new Promise<void>((r) => { open = r })
    const a = app([callTool('add_up', {}), say('The total is ₹250.')], {}, slow)
    const reply = chat(a.teovo, 'add it up')
    await until(() => a.jobs.length === 1)
    const id = a.jobs[0]!.runId
    // A worker took it and died: it holds a lease that runs out.
    expect(await a.storage.queue.claim(id, 'dead-worker', 1)).not.toBeNull()
    await new Promise((r) => setTimeout(r, 20))
    expect(await a.teovo.sweep()).toBe(1)
    expect(a.jobs.at(-1)).toMatchObject({ runId: id, again: true, priority: 10 })
    open()
    expect(await a.teovo.runQueued(id)).toEqual({ status: 'done' })
    await reply
  })

  it("a reply the app's queue never got (enqueue threw) still waits, and sweep hands it over again", async () => {
    let down = true
    const jobs: Job[] = []
    const errors: unknown[] = []
    const a = app([say('Riya owes ₹880.')], { requeueMs: 50, enqueue: (j) => { if (down) throw new Error('queue unreachable'); jobs.push(j) } }, undefined, { on: { error: (e) => { errors.push(e) } } })
    const res = await a.teovo.fetch(new Request('https://a.test/chat', { method: 'POST', body: JSON.stringify({ message: { id: 'q1', role: 'user', parts: [{ type: 'text', text: 'who owes?' }] } }) }))
    expect(res.status).toBe(200)   // the person is not shown a failure: the reply is waiting
    expect(String(errors[0])).toContain('queue unreachable')
    const id = [...a.storage.runs.keys()][0]!
    expect(await a.teovo.sweep()).toBe(0)   // not waiting long yet
    down = false
    await new Promise((r) => setTimeout(r, 70))
    expect(await a.teovo.sweep()).toBe(1)
    expect(jobs).toEqual([{ runId: id, priority: 10, again: true }])
    expect(await a.teovo.runQueued(id)).toEqual({ status: 'done' })
    expect(await res.text()).toContain('Riya owes ₹880.')
  })

  it('anyone streaming the reply hands it back when its worker dies, without waiting for a sweep', async () => {
    const a = app([say('ok')])
    const reply = chat(a.teovo, 'hi')
    await until(() => a.jobs.length === 1)
    const id = a.jobs[0]!.runId
    await a.storage.queue.claim(id, 'dead-worker', 1)
    await until(() => a.jobs.some((j) => j.again))
    await a.teovo.runQueued(id)
    await reply
  })

  it('a cancelled job hands the reply back unfinished, and the next job carries it on', async () => {
    let open!: () => void
    const slow = new Promise<void>((r) => { open = r })
    const a = app([callTool('add_up', {}), say('The total is ₹250.')], {}, slow)
    const reply = chat(a.teovo, 'add it up')
    await until(() => a.jobs.length === 1)
    const id = a.jobs[0]!.runId
    const ctrl = new AbortController()
    const first = a.teovo.runQueued(id, { signal: ctrl.signal })
    await until(() => a.model.doStreamCalls.length === 1)
    ctrl.abort()
    await first
    expect((await a.storage.queue.state(id))!.status).toBe('running')   // not ended: handed back
    open()
    expect(await a.teovo.runQueued(id)).toEqual({ status: 'done' })
    // The first stream ends with "resumed" (the panel reads the reply afresh); the reply is saved whole.
    const { threadId } = await reply
    const saved = (await a.storage.listMessages(threadId!)).at(-1)!
    expect(saved.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('')).toContain('The total is ₹250.')
  })

  it('a worker that lets a reply go (shutting down) shows the person no error and reports none', async () => {
    let open!: () => void
    const slow = new Promise<void>((r) => { open = r })
    const errors: unknown[] = []
    const a = app([callTool('add_up', {}), say('The total is ₹250.')], {}, slow, { on: { error: (e) => { errors.push(e) } } })
    const reply = chat(a.teovo, 'add it up')
    await until(() => a.jobs.length === 1)
    const id = a.jobs[0]!.runId
    const ctrl = new AbortController()
    const first = a.teovo.runQueued(id, { signal: ctrl.signal })
    await until(() => a.model.doStreamCalls.length === 1)
    ctrl.abort()
    await first
    open()
    await a.teovo.runQueued(id)
    const out = await reply
    expect(out.error).toBeUndefined()
    const saved = (await a.storage.listMessages(out.threadId!)).at(-1)!
    expect(saved.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('')).toContain('The total is ₹250.')
    const logged = (await a.storage.queue.events(id, 1, -1)).flatMap((e) => e.chunks as { type: string }[])
    expect(logged.some((c) => c.type === 'error')).toBe(false)
    expect(errors).toEqual([])
  })

  it("Teovo's own queue takes the highest priority first", async () => {
    const storage = memoryStorage()
    const job = (priority: number) => ({ identity: nisha, messageId: 'm', models: ['x'], priority })
    for (const [id, p] of [['00000000-0000-4000-8000-000000000001', 0], ['00000000-0000-4000-8000-000000000002', 10]] as const) {
      await storage.startRun({ id, threadId: 't', tenantId: 'shop', userId: 'nisha', status: 'queued' })
      await storage.queue.enqueue(id, job(p))
    }
    expect((await storage.queue.claimNext!('w', 1000))!.id).toBe('00000000-0000-4000-8000-000000000002')
    expect((await storage.queue.claimNext!('w', 1000))!.id).toBe('00000000-0000-4000-8000-000000000001')
    expect(await storage.queue.claimNext!('w', 1000)).toBeNull()
  })
})
