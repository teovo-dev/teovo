import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant } from './assistant'
import { defineCheck } from './checks'
import { memoryStorage } from './storage'
import { callTool, chat, say, scriptedModel, type Step } from './testing'
import { defineTool } from './tools'

const order = defineTool({
  name: 'add_order', kind: 'propose', description: 'Add an order', input: z.object({ name: z.string() }),
  run: async ({ name }) => { await new Promise((r) => setTimeout(r, 10)); return { kind: 'add_order', title: `Order for ${name}`, payload: { name } } },
})
const needsWords = defineCheck({ name: 'needs-words', check: (r) => (r.cards.length && !r.text.trim() ? 'Say in words what the cards are.' : null) })
const usage = { inputTokens: { total: 0, noCache: 0, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 0, text: 0, reasoning: undefined } }

type Prompt = { role: string; content: string | { type: string; toolCallId?: string; text?: string }[] }[]
/** Tool calls in a prompt that have no result after them (what the AI SDK refuses with MissingToolResultsError). */
function unanswered(prompt: unknown): string[] {
  const p = prompt as Prompt
  const answered = new Set(p.flatMap((m) => (m.role === 'tool' && Array.isArray(m.content) ? m.content.map((c) => c.toolCallId) : [])))
  return p.flatMap((m) => (m.role === 'assistant' && Array.isArray(m.content) ? m.content.filter((c) => c.type === 'tool-call' && !answered.has(c.toolCallId)).map((c) => c.toolCallId!) : []))
}

function app(steps: Step[], extra: { checks?: boolean; replyTool?: boolean } = {}) {
  const storage = memoryStorage()
  const model = scriptedModel(steps)
  const errors: unknown[] = []
  const teovo = createAssistant({
    identify: () => ({ tenantId: 't', userId: 'u', role: 'owner' }), asUser: () => null, tools: [order], instructions: 'Help.',
    storage, models: [model], ...(extra.checks ? { checks: [needsWords] } : {}), replyTool: extra.replyTool ?? false, on: { error: (e) => errors.push(e) },
  })
  return { teovo, model, storage, errors }
}

describe('a round that ends with tool calls not run', () => {
  // Seen from gemini-2.5-flash (Scoops, 8 Dec): a turn with propose calls that ended without a finish reason the AI SDK
  // runs tools on. The calls were never run (no cards), and the next request (the ask for words, or a done-check's
  // retry) failed with AI_MissingToolResultsError: "I could not put an answer together for that."
  const notRun = (): Step => ({ parts: [
    ...callTool('add_order', { name: 'Asha' }, ['add_order', { name: 'Ravi' }]).parts.filter((p) => p.type === 'tool-call'),
    { type: 'finish', finishReason: { unified: 'interrupted', raw: undefined }, usage },
  ] as LanguageModelV4StreamPart[] })

  for (const opts of [{}, { checks: true }, { checks: true, replyTool: true }]) {
    it(`carries on with the calls answered as not run, and the cards are made once${JSON.stringify(opts) === '{}' ? '' : ` ${JSON.stringify(opts)}`}`, async () => {
      const { teovo, model, errors } = app([
        notRun(),
        callTool('add_order', { name: 'Asha' }, ['add_order', { name: 'Ravi' }]),
        say('Two orders are ready for you to confirm.'),
      ], opts)
      const out = await chat(teovo, 'two orders: Asha and Ravi')
      // Reported (it is the model's fault, and worth seeing), and nothing else went wrong.
      expect(errors.map((e) => (e as Error).message)).toEqual([expect.stringContaining('before its tool calls ran (add_order, add_order)')])
      expect(out.text).toBe('Two orders are ready for you to confirm.')
      expect(out.cards.map((c) => c.title).sort()).toEqual(['Order for Asha', 'Order for Ravi'])
      expect(model.doStreamCalls.length).toBe(3)
      for (const call of model.doStreamCalls) expect(unanswered(call.prompt)).toEqual([])
      // The model was told those calls did not run, so it makes them again.
      expect(JSON.stringify(model.doStreamCalls[1]!.prompt)).toContain('was not run')
    })
  }

  it('answers them in the next message too', async () => {
    const { teovo, model, errors } = app([notRun(), say(''), say('Sorry, I could not do that.'), say('Hello.')])
    const first = await chat(teovo, 'two orders: Asha and Ravi')
    expect(first.text).toBe('Sorry, I could not do that.')
    await chat(teovo, 'hi', { threadId: first.threadId! })
    expect(errors).toHaveLength(1)   // the report above; no MissingToolResultsError
    for (const call of model.doStreamCalls) expect(unanswered(call.prompt)).toEqual([])
  })
})

describe('a done-check after a step that made cards', () => {
  for (const replyTool of [false, true]) {
    it(`retries with every card call answered, without making the cards again${replyTool ? ' (replyTool)' : ''}`, async () => {
      const { teovo, model, errors } = app([
        callTool('add_order', { name: 'Asha' }, ['add_order', { name: 'Ravi' }], ['suggest_follow_ups', { questions: ['Any more orders?'] }]),
        say('Two orders are ready for you to confirm.'),
      ], { checks: true, replyTool })
      const out = await chat(teovo, 'two orders: Asha and Ravi')
      expect(errors).toEqual([])
      expect(out.text).toBe('Two orders are ready for you to confirm.')
      expect(out.cards.map((c) => c.title).sort()).toEqual(['Order for Asha', 'Order for Ravi'])
      expect(model.doStreamCalls.length).toBe(2)
      expect(unanswered(model.doStreamCalls[1]!.prompt)).toEqual([])
    })
  }
})

describe('a rewrite after a done-check refused the words', () => {
  // Seen from gemini-2.5-flash in examples/shop: told its words were refused and the cards are still on screen, it called
  // the same propose tools again, and each card was shown twice.
  it('does not make the same cards again', async () => {
    const storage = memoryStorage()
    const model = scriptedModel([
      callTool('add_order', { name: 'Asha' }, ['add_order', { name: 'Ravi' }]),
      say('Two orders are ready.'),
      callTool('add_order', { name: 'Asha' }, ['add_order', { name: 'Ravi' }]),
      say('Checked: two orders are ready for you to confirm.'),
    ])
    const teovo = createAssistant({
      identify: () => ({ tenantId: 't', userId: 'u', role: 'owner' }), asUser: () => null, tools: [order], instructions: 'Help.', storage, models: [model],
      checks: [defineCheck({ name: 'refuse-first', check: (r) => (r.attempt === 0 ? 'Start with "Checked:".' : null) })],
    })
    const out = await chat(teovo, 'two orders: Asha and Ravi')
    expect(out.text).toBe('Checked: two orders are ready for you to confirm.')
    expect(out.cards.map((c) => c.title).sort()).toEqual(['Order for Asha', 'Order for Ravi'])
    expect((await storage.listCards(out.threadId!)).map((c) => c.title).sort()).toEqual(['Order for Asha', 'Order for Ravi'])
    expect(JSON.stringify(model.doStreamCalls[3]!.prompt)).toContain('ALREADY SHOWN')
  })
})

describe('an empty model turn', () => {
  // Seen from gemini-2.5-flash (Scoops, 8 Dec): a step of one empty text part carrying a thought signature, and no
  // output tokens. Carrying on sent it back as the last turn, and Gemini refused: "Requests ending with a model turn
  // are not supported."
  it('is left out when carrying on, so the request ends with the user', async () => {
    const empty: Step = { parts: [
      { type: 'text-start', id: 't', providerMetadata: { google: { thoughtSignature: 'sig' } } },
      { type: 'text-delta', id: 't', delta: '' },
      { type: 'text-end', id: 't' },
      { type: 'finish', finishReason: { unified: 'stop', raw: 'STOP' }, usage },
    ] as LanguageModelV4StreamPart[] }
    const { teovo, model, errors } = app([empty, say('Done.')])
    const out = await chat(teovo, 'Now add the sale')
    expect(errors).toEqual([])
    expect(out.text).toBe('Done.')
    expect((model.doStreamCalls[1]!.prompt as Prompt).at(-1)!.role).toBe('user')
  })
})
