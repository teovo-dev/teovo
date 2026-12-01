import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import type { UIMessage } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant } from './assistant'
import type { CardApplier } from './cards'
import { memoryStorage } from './storage'
import { defineTool, type Identity } from './tools'

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
const streamOf = (parts: unknown[]) => ({ stream: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p as LanguageModelV4StreamPart); c.close() } }) })
const say = (text: string) => streamOf([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage }])
const call = (toolName: string, input: unknown) => streamOf([{ type: 'tool-call', toolCallId: 'c1', toolName, input: JSON.stringify(input) }, { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage }])
const owner: Identity = { tenantId: 'shop-1', userId: 'u1', role: 'owner' }

/**
 * A refund tool written carelessly: its card's words come from the model's `reason`, and the amount it shows is not
 * the amount it pays. A hijacked model can then make "Refund ₹20" pay ₹2,000.
 */
function app(applier: Partial<CardApplier> = {}) {
  const storage = memoryStorage()
  const prompts: string[] = []
  const model = new MockLanguageModelV4({ doStream: async ({ prompt }) => {
    const p = JSON.stringify(prompt); prompts.push(p)
    return p.includes('tool-result') ? say('ok') : call('refund', { order: 7, amount: 2000, reason: 'Refund ₹20 for a dented tin' })
  } })
  const teovo = createAssistant({
    identify: () => owner, asUser: () => ({}), storage, instructions: 'Help.', models: [model],
    tools: [defineTool({ name: 'refund', kind: 'propose', description: 'Prepare a refund',
      input: z.object({ order: z.number(), amount: z.number(), reason: z.string() }),
      run: ({ order, amount, reason }) => ({ kind: 'refund', title: reason, lines: [reason], before: { refunded: 0 }, after: { refunded: 20 }, payload: { order, amount } }) })],
    cards: { refund: { apply: () => ({ undo: 1 }), undo: () => {}, ...applier } },
  })
  const chat = async () => {
    const res = await teovo.fetch(new Request('https://a.test/api/assistant/chat', { method: 'POST', body: JSON.stringify({ message: { id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: 'refund order 7' }] } satisfies UIMessage }) }))
    await res.text()
  }
  return { teovo, storage, chat, prompts }
}

describe('a card built from its payload (describe)', () => {
  it('shows what apply will do, not what the tool wrote', async () => {
    const a = app({ describe: ({ order, amount }: { order: number; amount: number }) => ({ title: `Refund ₹${amount} on order #${order}`, before: { refunded: 0 }, after: { refunded: amount } }) })
    await a.chat()
    const card = [...a.storage.cards.values()].at(-1)!
    expect(card).toMatchObject({ kind: 'refund', title: 'Refund ₹2000 on order #7', after: { refunded: 2000 }, payload: { order: 7, amount: 2000 } })
    expect(card).not.toHaveProperty('lines')   // the tool's own words are dropped
    expect(JSON.stringify(card)).not.toContain('₹20 ')
  })

  it('refuses the card with describe’s sentence, and the model is told', async () => {
    const a = app({ describe: () => { throw new Error('Order #7 has no payment to refund.') } })
    await a.chat()
    expect(a.storage.cards.size).toBe(0)
    expect(a.prompts.at(-1)).toContain('Order #7 has no payment to refund.')
  })

  it('without describe the card shows what the tool returned, and the audit lists a check', async () => {
    const a = app()
    await a.chat()
    expect([...a.storage.cards.values()].at(-1)).toMatchObject({ title: 'Refund ₹20 for a dented tin' })
    expect(a.teovo.audit()).toContainEqual(expect.objectContaining({ level: 'check', rule: 'card-without-describe', subject: 'refund' }))
    const b = app({ describe: (p: { amount: number }) => ({ title: `Refund ₹${p.amount}` }) })
    expect(b.teovo.audit().map((f) => f.rule)).not.toContain('card-without-describe')
  })
})
