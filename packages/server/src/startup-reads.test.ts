import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant, type AssistantConfig } from './assistant'
import { memoryStorage, type Storage } from './storage'
import { chat, say, scriptedModel } from './testing'
import { defineTool } from './tools'

/**
 * A store that takes a moment per call, as one reached over the network does, and records which calls were in
 * flight together. "Waves" are the waits a reply spends on its store: calls started while another is still out
 * share one.
 */
function slowStore(delayMs = 5) {
  const inner = memoryStorage()
  const log: string[] = []
  let out = 0
  let waves = 0
  let modelStartedAt = -1
  const wrap = <T extends object>(target: T): T => new Proxy(target, {
    get(t, key, r) {
      const v = Reflect.get(t, key, r)
      if (typeof v !== 'function') return v
      return async (...args: unknown[]) => {
        if (out === 0) waves++
        out++
        log.push(String(key))
        await new Promise((res) => setTimeout(res, delayMs))
        try { return await (v as (...a: unknown[]) => unknown).apply(t, args) } finally { out-- }
      }
    },
  })
  return { inner, storage: wrap(inner) as unknown as Storage, log, waves: () => waves, modelStarted: () => { if (modelStartedAt < 0) modelStartedAt = waves }, wavesBeforeModel: () => modelStartedAt, callsBeforeModel: () => log.length }
}

function app(s: ReturnType<typeof slowStore>, extra: Partial<AssistantConfig> = {}) {
  let before = -1
  const teovo = createAssistant({
    identify: () => ({ tenantId: 'shop-1', userId: 'u1', role: 'owner' }), asUser: () => null, instructions: 'Help.', storage: s.storage,
    models: [scriptedModel(() => { if (before < 0) { before = s.log.length; s.modelStarted() } return say('ok') })],
    tools: [defineTool({ name: 'list', kind: 'read', description: 'l', input: z.object({}), run: () => [1] })],
    ...extra,
  })
  return { teovo, callsBeforeModel: () => before }
}

describe('the reads a reply starts with', () => {
  it('are asked for together: a reply in an existing conversation waits on its store 10 times before the model, not 16', async () => {
    const s = slowStore()
    const { teovo, callsBeforeModel } = app(s)
    const first = await chat(teovo, 'hi')
    expect(first.status).toBe(200)
    // Count the second message: the conversation exists, as for nearly every message.
    const s2 = { from: s.log.length, waves: s.waves() }
    let wavesAtModel = -1
    const teovo2 = createAssistant({
      identify: () => ({ tenantId: 'shop-1', userId: 'u1', role: 'owner' }), asUser: () => null, instructions: 'Help.', storage: s.storage,
      models: [scriptedModel(() => { if (wavesAtModel < 0) wavesAtModel = s.waves(); return say('ok') })], tools: [],
    })
    expect((await chat(teovo2, 'and again', { threadId: first.threadId! })).status).toBe(200)
    const calls = s.log.slice(s2.from)
    // The conversation's row is read once for the whole request (it was three times).
    expect(calls.filter((c) => c === 'getThread')).toHaveLength(1)
    // Settings (the tenant's and the switches) and the three limit reads go out together, in one wait.
    const at = calls.indexOf('tenantSettings')
    expect(calls.slice(at, at + 5).sort()).toEqual(['budgets', 'runningRuns', 'tenantSettings', 'tenantSettings', 'usage'])
    // Waits on the store before the model starts: 10 (it was 16).
    expect(wavesAtModel - s2.waves).toBeLessThanOrEqual(10)
    expect(callsBeforeModel()).toBeGreaterThan(0)
  })

  it('still refuse in the same order, and a refusal still leaves nothing behind', async () => {
    // Switched off and over the limit: the switch is what the person is told, as before.
    const s = slowStore(1)
    await s.inner.saveTenantSettings('shop-1', { enabled: false })
    const off = app(s, { limits: { user: { messages: 0 } } })
    expect(await chat(off.teovo, 'hi')).toMatchObject({ status: 403 })
    expect(s.inner.threads.size + s.inner.runs.size + s.inner.messages.size).toBe(0)

    // Over the limit in a new conversation: no conversation, run or message is made.
    const s2 = slowStore(1)
    const hits: unknown[] = []
    const limited = app(s2, { limits: { user: { messages: 0 } }, on: { limit: (h) => hits.push(h.scope) } })
    expect(await chat(limited.teovo, 'hi')).toMatchObject({ status: 429 })
    expect(s2.log).not.toContain('createThread')
    expect(s2.log).not.toContain('startRun')
    expect(s2.inner.threads.size + s2.inner.runs.size + s2.inner.messages.size).toBe(0)
    expect(hits).toEqual(['user'])

    // Someone else's conversation while over the limit: the limit, not "not found", as before.
    const t = await s2.inner.createThread('shop-1', 'someone-else')
    expect(await chat(limited.teovo, 'hi', { threadId: t.id })).toMatchObject({ status: 429 })
    // And within the limit it is not found, with nothing saved in it.
    const s3 = slowStore(1)
    const t3 = await s3.inner.createThread('shop-1', 'someone-else')
    expect(await chat(app(s3).teovo, 'hi', { threadId: t3.id })).toMatchObject({ status: 404 })
    expect(s3.inner.messages.get(t3.id) ?? []).toEqual([])
    expect(s3.inner.runs.size).toBe(0)
  })

  it('a failing read is reported as it was: the earlier refusal wins over a later read that broke', async () => {
    const s = slowStore(1)
    await s.inner.saveTenantSettings('shop-1', { enabled: false })
    // The limit reads now start before the settings are looked at; when they break, the switch still answers.
    s.inner.usage = async () => { throw new Error('the store is down') }
    s.inner.budgets = async () => { throw new Error('the store is down') }
    const unhandled: unknown[] = []
    const onUnhandled = (e: unknown) => unhandled.push(e)
    process.on('unhandledRejection', onUnhandled)
    try {
      expect(await chat(app(s).teovo, 'hi')).toMatchObject({ status: 403 })
      await new Promise((r) => setTimeout(r, 20))
      expect(unhandled).toEqual([])
    } finally { process.off('unhandledRejection', onUnhandled) }
  })

  it('a first message is saved once its title and words are both in, then counted', async () => {
    const s = slowStore(1)
    const r = await chat(app(s).teovo, 'What sold best this week?')
    expect(r.status).toBe(200)
    expect([...s.inner.threads.values()][0]!.title).toBe('What sold best this week?')
    const i = (name: string) => s.log.indexOf(name)
    expect(i('addUsage')).toBeGreaterThan(Math.max(i('saveMessages'), i('setThreadTitle')))
    expect(i('createThread')).toBeGreaterThan(Math.max(i('usage'), i('budgets'), i('runningRuns')))
  })
})
