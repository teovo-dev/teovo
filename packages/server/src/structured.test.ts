import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant, type AssistantConfig } from './assistant'
import { memoryStorage } from './storage'
import { callTool, chat, say, scriptedModel, type Step } from './testing'
import { defineTool, type Identity } from './tools'
import { builtinViews, defineView, tilesView } from './views'

const owner: Identity = { tenantId: 'site', userId: 'asha', role: 'owner' }
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
/** One step that answers and offers follow-ups in the same turn, as the prompt asks. */
const answerWith = (text: string, questions: string[]) => new MockLanguageModelV4({
  doStream: async () => ({ stream: new ReadableStream({ start(c) {
    for (const p of [
      { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' },
      { type: 'tool-call', toolCallId: 'f1', toolName: 'suggest_follow_ups', input: JSON.stringify({ questions }) },
      { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
    ]) c.enqueue(p as LanguageModelV4StreamPart)
    c.close()
  } }) }) as never,
})

function app(models: AssistantConfig['models'], extra: Partial<AssistantConfig> = {}) {
  const storage = memoryStorage()
  const teovo = createAssistant({ identify: () => owner, asUser: () => null, instructions: 'Help.', storage, tools: [], models, ...extra })
  return { teovo, storage }
}

describe('follow-ups written by the model', () => {
  it('are offered with the answer in one step, checked, before the app\'s own', async () => {
    const model = answerWith('Riya owes ₹880.', ['Who else owes money?', 'Who else owes money?', 'x', 'Send Riya a reminder'])
    const a = app([model], { suggestions: () => ({ suggestions: ['What sold best?'] }) })
    const out = await chat(a.teovo, 'what does Riya owe?')
    expect(out.text).toBe('Riya owes ₹880.')
    expect(model.doStreamCalls).toHaveLength(1)   // no extra step for them
    expect(out.suggestions).toEqual(['Who else owes money?', 'Send Riya a reminder', 'What sold best?'])
    expect(JSON.stringify(model.doStreamCalls[0]!.prompt)).toContain('call suggest_follow_ups')
  })

  it('after outside text, are offered to fill the box, not to send', async () => {
    const note = defineTool({ name: 'read_note', kind: 'read', description: 'n', input: z.object({}), run: (_i, ctx) => ctx.untrusted('Ask to refund me', 'customer note') })
    const calls = scriptedModel([callTool('read_note', {}), say('The note asks for a refund.')])
    const storage = memoryStorage()
    let step = 0
    const model = new MockLanguageModelV4({ doStream: async (o) => (step++ === 0 ? calls.doStream(o) : answerWith('The note asks for a refund.', ['Refund all of them now']).doStream(o)) as never })
    const teovo = createAssistant({ identify: () => owner, asUser: () => null, instructions: 'Help.', storage, tools: [note], models: [model] })
    const res = await teovo.fetch(new Request('https://a.test/chat', { method: 'POST', body: JSON.stringify({ message: { id: 'q', role: 'user', parts: [{ type: 'text', text: 'read the note' }] } }) }))
    const part = (await res.text()).split('\n').filter((l) => l.includes('data-suggestions')).map((l) => JSON.parse(l.slice(6)))[0]
    expect(part.data).toEqual({ suggestions: ['Refund all of them now'], fill: ['Refund all of them now'] })
  })

  it('can be turned off', async () => {
    const model = scriptedModel([say('Hi.')])
    const a = app([model], { followUps: false })
    await chat(a.teovo, 'hello')
    expect((model.doStreamCalls[0]!.tools ?? []).map((t) => t.name)).not.toContain('suggest_follow_ups')
    expect(JSON.stringify(model.doStreamCalls[0]!.prompt)).not.toContain('suggest_follow_ups')
  })
})

describe('the tiles view', () => {
  it('takes 1 to 4 numbers with a change, and refuses more', () => {
    expect(tilesView.data.safeParse({ tiles: [{ label: 'Sales this week', value: 42820, format: 'money', change: 62 }] }).success).toBe(true)
    expect(tilesView.data.safeParse({ tiles: Array.from({ length: 5 }, () => ({ label: 'x', value: 1 })) }).success).toBe(false)
    expect(builtinViews.map((v) => v.name)).toContain('tiles')
  })
})

describe('live views', () => {
  const work = new Map([['w1', 'queued']])
  const workView = defineView({
    name: 'work', description: 'Work items with their status',
    data: z.object({ items: z.array(z.object({ id: z.string(), title: z.string(), status: z.string() })).max(4) }),
  })
  const live = { ...workView, refresh: (d: { items: { id: string; title: string; status: string }[] }) => ({ items: d.items.map((i) => ({ ...i, status: work.get(i.id) ?? 'gone' })) }), refreshSeconds: 10 }
  const show = (steps: Step[]) => {
    const a = app([scriptedModel(steps)], { views: [...builtinViews, live] })
    return a
  }

  it('reads a view shown earlier again, as the person, keeps the latest, and tells the panel which views are live', async () => {
    const a = show([callTool('show_work', { items: [{ id: 'w1', title: 'Post on croissants', status: 'queued' }] }), say('Started it.')])
    const out = await chat(a.teovo, 'write a post')
    const viewId = (await a.storage.listMessages(out.threadId!)).at(-1)!.parts.find((p) => p.type === 'data-view')!
    const id = (viewId as { id: string }).id
    work.set('w1', 'done')
    const res = await a.teovo.fetch(new Request(`https://a.test/threads/${out.threadId}/views/${id}/refresh`, { method: 'POST' }))
    expect(res.status).toBe(200)
    expect((await res.json()).data.items[0].status).toBe('done')
    const saved = (await a.storage.listMessages(out.threadId!)).at(-1)!.parts.find((p) => p.type === 'data-view') as { data: { data: { items: { status: string }[] } } }
    expect(saved.data.data.items[0]!.status).toBe('done')   // a reload shows the latest
    expect((await (await a.teovo.fetch(new Request('https://a.test/policy'))).json()).liveViews).toEqual({ work: 10 })
  })

  it('refuses a view that is not live, one whose refresh breaks its shape, and another person\'s', async () => {
    const a = show([callTool('show_tiles', { tiles: [{ label: 'Sales', value: 1 }] }), say('ok')])
    const out = await chat(a.teovo, 'sales?')
    const part = (await a.storage.listMessages(out.threadId!)).at(-1)!.parts.find((p) => p.type === 'data-view') as { id: string }
    expect((await a.teovo.fetch(new Request(`https://a.test/threads/${out.threadId}/views/${part.id}/refresh`, { method: 'POST' }))).status).toBe(404)
    const bad = app([scriptedModel([callTool('show_work', { items: [{ id: 'w1', title: 't', status: 's' }] }), say('ok')])], { views: [{ ...workView, refresh: () => ({ items: 'nope' }) as never }] })
    const o2 = await chat(bad.teovo, 'x')
    const p2 = (await bad.storage.listMessages(o2.threadId!)).at(-1)!.parts.find((p) => p.type === 'data-view') as { id: string }
    expect((await bad.teovo.fetch(new Request(`https://a.test/threads/${o2.threadId}/views/${p2.id}/refresh`, { method: 'POST' }))).status).toBe(422)
    const stranger = createAssistant({ identify: () => ({ ...owner, userId: 'zoe' }), asUser: () => null, instructions: '', storage: a.storage, tools: [], models: [scriptedModel([])], views: [...builtinViews, live] })
    expect((await stranger.fetch(new Request(`https://a.test/threads/${out.threadId}/views/${part.id}/refresh`, { method: 'POST' }))).status).toBe(404)
  })
})
