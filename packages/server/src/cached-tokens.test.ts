import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant, type AssistantConfig } from './assistant'
import { memoryStorage } from './storage'
import { chat } from './testing'
import { defineTool } from './tools'

// Each step reads 1,000 tokens, 800 of them from the provider's cache, and writes 100.
const usage = { inputTokens: { total: 1000, noCache: 200, cacheRead: 800, cacheWrite: undefined }, outputTokens: { total: 100, text: 100, reasoning: undefined } }
const stream = (parts: unknown[]) => ({ stream: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p as LanguageModelV4StreamPart); c.close() } }) })
const fin = (unified: string) => ({ type: 'finish', finishReason: { unified, raw: undefined }, usage })

function app(extra: Partial<AssistantConfig> = {}) {
  const storage = memoryStorage()
  const model = new MockLanguageModelV4({
    modelId: 'gemini-test',
    doStream: async ({ toolChoice, tools }) => (toolChoice?.type === 'none' || !tools?.length
      ? stream([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Done.' }, { type: 'text-end', id: 't' }, fin('stop')])
      : stream([{ type: 'tool-call', toolCallId: `c${Math.random()}`, toolName: 'look', input: '{}' }, fin('tool-calls')])) as never,
  })
  const look = defineTool({ name: 'look', kind: 'read', description: 'Look', input: z.object({}), run: () => ({ found: 1 }) })
  const teovo = createAssistant({ identify: () => ({ tenantId: 'site', userId: 'asha', role: 'owner' }), asUser: () => null, instructions: 'Help.', storage, tools: [look], models: [model], ...extra })
  return { teovo, storage, model }
}

describe('cached input tokens', () => {
  it('are recorded apart (part of the input tokens, not on top), and the dashboard does not count them twice', async () => {
    const a = app({ replyLimits: { steps: 2 } })
    await chat(a.teovo, 'dig')
    const sum = (unit: string) => a.storage.usageRows.filter((r) => r.unit === unit).reduce((n, r) => n + r.amount, 0)
    expect(sum('input_tokens')).toBe(2000)
    expect(sum('cached_input_tokens')).toBe(1600)
    const { dashboard: d } = await (await a.teovo.fetch(new Request('https://a.test/dashboard'))).json() as { dashboard: { totals: { inputTokens: number; cachedInputTokens: number; outputTokens: number }; days?: { tokens: number }[] } }
    expect(d.totals).toMatchObject({ inputTokens: 2000, cachedInputTokens: 1600, outputTokens: 200 })
    expect(d.days!.reduce((n, x) => n + x.tokens, 0)).toBe(2200)
  })

  it('cost at the cached price when prices give cachedInput, else at the input price', async () => {
    // With cachedInput: 200 × 1 + 800 × 0.25 + 100 × 10 = 1,400 per million a step, so 0.004 is passed after 3 steps.
    const cheap = app({ replyLimits: { cost: 0.004, prices: { 'gemini-test': { input: 1, cachedInput: 0.25, output: 10 } } } })
    await chat(cheap.teovo, 'dig')
    expect(cheap.model.doStreamCalls.map((c) => (c.tools?.length ? c.toolChoice?.type : 'no tools'))).toEqual(['auto', 'auto', 'auto', 'no tools'])
    // Without it every input token costs 1: 2,000 per million a step, so 0.004 is reached after 2.
    const full = app({ replyLimits: { cost: 0.004, prices: { 'gemini-test': { input: 1, output: 10 } } } })
    await chat(full.teovo, 'dig')
    expect(full.model.doStreamCalls.map((c) => (c.tools?.length ? c.toolChoice?.type : 'no tools'))).toEqual(['auto', 'auto', 'no tools'])
  })
})
