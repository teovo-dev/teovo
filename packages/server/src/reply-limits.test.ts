import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant, type AssistantConfig } from './assistant'
import type { LimitHit } from './limits'
import { memoryStorage } from './storage'
import { chat } from './testing'
import { defineTool, type Identity } from './tools'

const owner: Identity = { tenantId: 'site', userId: 'asha', role: 'owner' }
const staff: Identity = { tenantId: 'site', userId: 'ravi', role: 'staff' }
// Each step reads 1,000 tokens and writes 100, so fees can be counted.
const usage = { inputTokens: { total: 1000, noCache: 1000, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 100, text: 100, reasoning: undefined } }
const stream = (parts: unknown[]) => ({ stream: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p as LanguageModelV4StreamPart); c.close() } }) })
const fin = (unified: string) => ({ type: 'finish', finishReason: { unified, raw: undefined }, usage })
/** A model that calls the lookup tool until it is told to use none or given none, then answers. */
function busyModel() {
  return new MockLanguageModelV4({
    modelId: 'gemini-test',
    doStream: async ({ toolChoice, tools }) => (toolChoice?.type === 'none' || !tools?.length
      ? stream([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Here is what I found so far.' }, { type: 'text-end', id: 't' }, fin('stop')])
      : stream([{ type: 'tool-call', toolCallId: `c${Math.random()}`, toolName: 'look', input: '{}' }, fin('tool-calls')])) as never,
  })
}

function app(extra: Partial<AssistantConfig>, who: Identity = owner) {
  const storage = memoryStorage()
  const model = busyModel()
  const hits: LimitHit[] = []
  const look = defineTool({ name: 'look', kind: 'read', description: 'Look something up', input: z.object({}), run: () => ({ found: 1 }) })
  const teovo = createAssistant({ identify: () => who, asUser: () => null, instructions: 'Help.', storage, tools: [look], models: [model], on: { limit: (h) => hits.push(h) }, ...extra })
  const limitSteps = () => storage.steps.filter((s) => s.type === 'limit')
  return { teovo, storage, model, hits, limitSteps, prompts: () => model.doStreamCalls.map((c) => JSON.stringify(c.prompt)) }
}

describe('reply limits', () => {
  it('steps: the last step is told so and given no tools, so the reply ends with an answer; on the record', async () => {
    const a = app({ replyLimits: { steps: 4 } })
    const out = await chat(a.teovo, 'dig into everything')
    expect(out.text).toBe('Here is what I found so far.')
    expect(a.model.doStreamCalls.map((c) => c.toolChoice?.type)).toEqual(['auto', 'auto', 'auto', 'none'])
    expect(a.prompts()[3]).toContain('This is your last step (this reply may take 4 steps)')
    expect(a.limitSteps()).toEqual([expect.objectContaining({ name: 'steps', error: 'It stopped after 4 steps (the limit is 4).' })])
    expect(a.hits).toEqual([{ scope: 'reply', unit: 'steps', limit: 4, used: 4 }])
  })

  it('the default is 8 steps; an app that needs more raises it', async () => {
    const a = app({})
    await chat(a.teovo, 'dig')
    expect(a.model.doStreamCalls).toHaveLength(8)
    const b = app({ replyLimits: { steps: 30 } })
    await chat(b.teovo, 'dig')
    expect(b.model.doStreamCalls).toHaveLength(30)
  })

  it('cost: counts model fees from the prices; warned at 80%, stopped at the limit', async () => {
    // 1,000 in at 1 per million and 100 out at 10 per million: 0.002 a step.
    const a = app({ replyLimits: { cost: 0.006, prices: { 'gemini-test': { input: 1, output: 10 } } } })
    const out = await chat(a.teovo, 'dig')
    expect(out.text).toBe('Here is what I found so far.')
    // After 2 steps (0.004) it is under 80% (0.0048); after 3 (0.006) it is at the limit and stops, and the reply is
    // asked for its answer in words, with no tools at all.
    expect(a.model.doStreamCalls.map((c) => (c.tools?.length ? c.toolChoice?.type : 'no tools'))).toEqual(['auto', 'auto', 'auto', 'no tools'])
    expect(a.limitSteps()[0]).toMatchObject({ name: 'cost', error: 'It stopped at 0.006 in model fees (the limit is 0.006).' })
    expect(a.hits[0]).toMatchObject({ scope: 'reply', unit: 'cost', limit: 0.006 })
  })

  it('seconds: near the end of its time the reply answers instead of looking further', async () => {
    const a = app({ replyLimits: { seconds: 0.001 } })
    const out = await chat(a.teovo, 'dig')
    expect(out.text).toBe('Here is what I found so far.')
    expect(a.prompts()[0]).toContain('nearly out of time')
    expect(a.hits[0]).toMatchObject({ scope: 'reply', unit: 'seconds' })
  })

  it('can differ per person (a function), and an ordinary reply leaves nothing on the record', async () => {
    const limits = ({ identity }: { identity: Identity }) => (identity.role === 'owner' ? { steps: 5 } : { steps: 2 })
    const a = app({ replyLimits: limits }, staff)
    await chat(a.teovo, 'dig')
    expect(a.model.doStreamCalls).toHaveLength(2)
    const b = app({ replyLimits: limits }, owner)
    await chat(b.teovo, 'dig')
    expect(b.model.doStreamCalls).toHaveLength(5)
    const quiet = app({})
    quiet.model.doStream = async () => stream([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Hi.' }, { type: 'text-end', id: 't' }, fin('stop')]) as never
    await chat(quiet.teovo, 'hello')
    expect(quiet.limitSteps()).toEqual([])
    expect(quiet.hits).toEqual([])
  })

  it('warn: false stops at the limit without telling the model', async () => {
    const a = app({ replyLimits: { steps: 3, warn: false } })
    await chat(a.teovo, 'dig')
    expect(a.prompts().some((p) => p.includes('This is your last step'))).toBe(false)
    expect(a.hits[0]).toMatchObject({ unit: 'steps' })
  })
})
