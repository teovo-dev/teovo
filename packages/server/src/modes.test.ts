// Modes (createAssistant `modes`): the person picks a way of answering by name; the server decides what that means.
import type { LanguageModelV4CallOptions, LanguageModelV4StreamPart } from '@ai-sdk/provider'
import type { UIMessage } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { createAssistant, type AssistantConfig, type ReplyEvent } from './assistant'
import { auditConfig } from './audit'
import { memoryAnswers } from './ready'
import { memoryStorage } from './storage'
import { runTrace } from './trace'
import type { Identity } from './tools'

const usage = { inputTokens: { total: 7, noCache: 7, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 3, text: 3, reasoning: undefined } }
const say = (t: string) => ({ stream: new ReadableStream({ start(c) {
  for (const p of [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: t }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage }]) c.enqueue(p as LanguageModelV4StreamPart)
  c.close()
} }) })
/** A model that says which one it is, and keeps the options of every call it got. */
function model(id: string) {
  const calls: LanguageModelV4CallOptions[] = []
  const m = new MockLanguageModelV4({ provider: 'test', modelId: id, doStream: async (o) => { calls.push(o); return say(`from ${id}`) } })
  return Object.assign(m, { calls })
}

const owner: Identity = { tenantId: 't', userId: 'u', role: 'owner' }
const staff: Identity = { tenantId: 't', userId: 's', role: 'staff' }

function setup(extra: Partial<AssistantConfig> = {}) {
  const storage = memoryStorage()
  const flash = model('flash'), pro = model('pro'), base = model('base')
  let who = owner
  const replies: ReplyEvent[] = []
  const teovo = createAssistant({
    identify: () => who, asUser: () => null, tools: [], instructions: 'Help.', storage, models: [base],
    modes: {
      quick: { label: 'Quick', models: [flash], reasoning: 'none' },
      thorough: { label: 'Thorough', description: 'Slower, for hard questions', models: [pro], reasoning: 'high', providerOptions: { google: { thinkingConfig: { thinkingBudget: 8000 } } }, roles: ['owner'] },
    },
    on: { reply: (e) => { replies.push(e) } },
    ...extra,
  })
  const send = async (text: string, mode?: unknown) => {
    const res = await teovo.fetch(new Request('https://a.test/chat', { method: 'POST', body: JSON.stringify({ ...(mode !== undefined ? { mode } : {}), message: { id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text }] } satisfies UIMessage }) }))
    return res.text()
  }
  const policy = async () => (await teovo.fetch(new Request('https://a.test/policy'))).json() as Promise<{ modes?: unknown[]; mode?: string }>
  return { teovo, storage, flash, pro, base, send, policy, replies, as: (i: Identity) => { who = i } }
}

describe('modes', () => {
  it('tells the panel the modes this person may pick, with words only: no models, no options', async () => {
    const s = setup()
    const forOwner = await s.policy()
    expect(forOwner).toMatchObject({ mode: 'quick', modes: [{ name: 'quick', label: 'Quick' }, { name: 'thorough', label: 'Thorough', description: 'Slower, for hard questions' }] })
    expect(JSON.stringify(forOwner)).not.toMatch(/flash|pro|thinking|reasoning|roles/)
    s.as(staff)
    expect((await s.policy()).modes).toEqual([{ name: 'quick', label: 'Quick' }])
    // An app without modes says nothing about them.
    const plain = setup({ modes: undefined })
    expect(await plain.policy()).not.toHaveProperty('modes')
  })

  it('answers on the picked mode’s models, with its reasoning level and provider options', async () => {
    const s = setup()
    expect(await s.send('why did sales drop?', 'thorough')).toContain('from pro')
    expect(s.pro.calls[0]).toMatchObject({ reasoning: 'high', providerOptions: { google: { thinkingConfig: { thinkingBudget: 8000 } } } })
    expect(await s.send('sales today?', 'quick')).toContain('from flash')
    expect(s.flash.calls[0]!.reasoning).toBe('none')
    expect(s.flash.calls[0]!.providerOptions?.google).toBeUndefined()
  })

  it('uses the default for no pick, an unknown name, or anything that is not a name', async () => {
    const s = setup({ defaultMode: 'thorough' })
    for (const asked of [undefined, 'turbo', '__proto__', 'constructor', { models: ['pro'] }, ['thorough'], 7]) {
      expect(await s.send('hi', asked)).toContain('from pro')
    }
    expect(s.flash.calls).toHaveLength(0)
  })

  it('never runs a mode for a role that may not use it, whatever the browser sends', async () => {
    const s = setup({ defaultMode: 'thorough' })
    s.as(staff)
    // The default is not theirs either: they get the first mode they may use.
    expect(await s.send('hi', 'thorough')).toContain('from flash')
    expect(await s.send('hi')).toContain('from flash')
    expect(s.pro.calls).toHaveLength(0)
    expect([...s.storage.runs.values()].map((r) => r.mode)).toEqual(['quick', 'quick'])
  })

  it('a role with no mode at all answers on the app’s models, with no mode', async () => {
    const s = setup({ modes: { deep: { label: 'Deep', models: [model('deep')], roles: ['owner'] } } })
    s.as(staff)
    expect(await s.policy()).not.toHaveProperty('modes')
    expect(await s.send('hi', 'deep')).toContain('from base')
    expect([...s.storage.runs.values()][0]!.mode).toBeUndefined()
  })

  it('a model switched off stays off in every mode', async () => {
    const s = setup({ modes: { quick: { label: 'Quick', models: [model('flash')] }, thorough: { label: 'Thorough', models: [model('pro'), model('spare')] } } })
    await s.teovo.setSwitches({ modelsOff: ['pro'] })
    expect(await s.send('hi', 'thorough')).toContain('from spare')
  })

  it('a tenant’s own key answers on its own models in every mode, with the mode’s reasoning', async () => {
    const own = model('tenant-flash')
    Object.assign(own, { doGenerate: async () => ({ content: [{ type: 'text', text: 'OK' }], finishReason: { unified: 'stop', raw: undefined }, usage, warnings: [] }) })
    const s = setup({ tenantKeys: { secret: 'a-long-secret-for-sealing-tenant-keys-0123456789', providers: { google: { label: 'Google Gemini', models: () => [own] } } } })
    const saved = await s.teovo.fetch(new Request('https://a.test/settings/model-key', { method: 'PUT', body: JSON.stringify({ provider: 'google', apiKey: 'AIza-tenant-key-9876' }) }))
    expect(saved.status).toBe(200)
    expect(await s.send('why?', 'thorough')).toContain('from tenant-flash')
    expect(s.pro.calls).toHaveLength(0)
    expect(own.calls[0]!.reasoning).toBe('high')
  })

  it('a mode without models keeps the app’s routing, which is told the mode', async () => {
    const seen: unknown[] = []
    const cheap = model('cheap')
    const s = setup({
      modes: { quick: { label: 'Quick' }, thorough: { label: 'Thorough', reasoning: 'high' } },
      route: (ctx) => { seen.push(ctx.mode); return ctx.mode === 'quick' ? [cheap] : undefined },
    })
    expect(await s.send('hi', 'quick')).toContain('from cheap')
    expect(await s.send('hi', 'thorough')).toContain('from base')
    expect(seen).toEqual(['quick', 'thorough'])
    expect(s.base.calls[0]!.reasoning).toBe('high')
  })

  it('gives the mode to replyLimits and spend.hold, and a mode’s own limits win', async () => {
    const limitsFor: unknown[] = [], holds: unknown[] = [], reached: unknown[] = []
    const s = setup({
      modes: { quick: { label: 'Quick', replyLimits: { steps: 1 } }, thorough: { label: 'Thorough' } },
      replyLimits: ({ mode }) => { limitsFor.push(mode); return { steps: 4 } },
      spend: { hold: ({ mode }) => { holds.push(mode); return mode === 'thorough' ? 5 : 1 }, reserve: () => true, settle: () => {} },
      on: { limit: (hit) => { reached.push(hit) } },
    })
    await s.send('hi', 'quick')
    await s.send('hi', 'thorough')
    expect(limitsFor).toEqual(['quick', 'thorough'])
    expect(holds).toEqual(['quick', 'thorough'])
    // The quick reply ran under the mode's one step, the thorough one under the app's four.
    expect(reached).toEqual([expect.objectContaining({ scope: 'reply', unit: 'steps', limit: 1 })])
  })

  it('keeps an answer per mode: a Quick answer is never given for a Thorough question', async () => {
    const s = setup({ cache: { store: memoryAnswers() } })
    expect(await s.send('what sells best?', 'quick')).toContain('from flash')
    expect(await s.send('what sells best?', 'thorough')).toContain('from pro')
    expect(await s.send('what sells best?', 'quick')).toContain('from flash')
    expect([s.flash.calls.length, s.pro.calls.length]).toEqual([1, 1])   // the third came from the cache
  })

  it('says which mode answered: in the run log, the trace, the reply’s metadata and on.reply', async () => {
    const s = setup()
    const body = await s.send('why?', 'thorough')
    expect(body).toContain('"mode":"thorough"')
    const run = [...s.storage.runs.values()][0]!
    expect(run.mode).toBe('thorough')
    expect(s.replies[0]).toMatchObject({ mode: 'thorough', models: ['pro'] })
    const detail = await s.storage.getRun!('t', run.id)
    expect(detail!.mode).toBe('thorough')
    expect(JSON.stringify(runTrace(detail!))).toContain('"teovo.mode"')
  })

  it('teovo.start answers in the mode the app names, if that person may use it', async () => {
    const s = setup()
    await s.teovo.start({ identity: owner, text: 'Morning check', mode: 'thorough', db: null })
    await s.teovo.start({ identity: staff, text: 'Morning check', mode: 'thorough', db: null })
    expect(s.replies.map((r) => [r.mode, r.models[0]])).toEqual([['thorough', 'pro'], ['quick', 'flash']])
  })

  it('a queued reply keeps its mode on the server that runs it, and loses it if the role no longer may use it', async () => {
    const roles: string[] = ['owner']
    const s = setup({
      runs: { asUser: () => null, inline: false },
      modes: { quick: { label: 'Quick', models: [model('flash')] }, thorough: { label: 'Thorough', models: [model('pro')], reasoning: 'high', get roles() { return roles } } },
    })
    const sent = s.send('why?', 'thorough')
    await new Promise((r) => setTimeout(r, 20))
    expect(await s.teovo.work()).toBe(1)
    expect(await sent).toContain('from pro')

    const again = s.send('and now?', 'thorough')
    await new Promise((r) => setTimeout(r, 20))
    roles.splice(0, 1, 'admin')   // the app took the mode from owners while the reply waited
    expect(await s.teovo.work()).toBe(1)
    expect(await again).not.toContain('"mode":"thorough"')
  })

  it('refuses a setup with a bad mode name, no label, or a default that is not a mode', () => {
    const make = (c: Partial<AssistantConfig>) => () => createAssistant({ identify: () => null, asUser: () => null, tools: [], instructions: '', storage: memoryStorage(), models: [model('m')], ...c })
    expect(make({ modes: { 'has space': { label: 'X' } } })).toThrow(/mode name/)
    expect(make({ modes: { ok: { label: ' ' } } })).toThrow(/label/)
    expect(make({ modes: { ok: { label: 'Ok' } }, defaultMode: 'other' })).toThrow(/defaultMode/)
    expect(make({ defaultMode: 'toString' })).toThrow(/defaultMode/)
  })

  it('the audit points at a costly mode anyone may pick', () => {
    const config = (roles?: string[]): AssistantConfig => ({
      identify: () => null, asUser: () => null, tools: [], instructions: '', storage: memoryStorage(), models: [model('flash')],
      replyLimits: { prices: { flash: { input: 0.3, output: 2.5 }, pro: { input: 2, output: 15 } } },
      modes: { quick: { label: 'Quick' }, thorough: { label: 'Thorough', models: [model('pro')], ...(roles ? { roles } : {}) } },
    })
    expect(auditConfig(config()).filter((f) => f.rule === 'costly-mode-for-everyone')).toMatchObject([{ level: 'check', subject: 'thorough' }])
    expect(auditConfig(config(['owner'])).filter((f) => f.rule === 'costly-mode-for-everyone')).toEqual([])
  })
})
