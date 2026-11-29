import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant, type AssistantConfig, type ReplyEvent } from './assistant'
import { memoryStorage } from './storage'
import { callTool, chat, say, scriptedModel, type Step } from './testing'
import { defineTool, type Identity } from './tools'

const asha: Identity = { tenantId: 'site', userId: 'asha', role: 'owner' }

function app(steps: Step[], extra: Partial<AssistantConfig> = {}) {
  const storage = memoryStorage()
  const events: ReplyEvent[] = []
  const errors: unknown[] = []
  const orders = new Map([[4, 'Baking']])
  const model = scriptedModel(steps, { modelId: 'gemini-test' })
  const teovo = createAssistant({
    identify: () => asha, asUser: () => null, instructions: 'Help.', storage, models: [model], reports: true, redact: { patterns: ['phone'] },
    tools: [
      defineTool({ name: 'find_order', kind: 'read', description: 'o', input: z.object({ no: z.number() }), run: ({ no }) => ({ no, status: orders.get(no) }) }),
      defineTool({ name: 'broken', kind: 'read', description: 'b', input: z.object({}), run: () => { throw new Error('No such thing') } }),
      defineTool({ name: 'set_status', kind: 'propose', description: 's', input: z.object({ no: z.number(), status: z.string() }), run: ({ no, status }) => ({ kind: 'set_status', title: `Order #${no} → ${status}`, payload: { no, status } }) }),
    ],
    cards: { set_status: { risk: 'low', apply: ({ no, status }: { no: number; status: string }) => { orders.set(no, status); return { undo: no } }, undo: () => {} } },
    on: { reply: (e) => { events.push(e) }, error: (e) => { errors.push(e) } },
    ...extra,
  })
  return { teovo, storage, events, errors }
}

describe('on.reply: the whole reply, once it has ended', () => {
  it('says what was asked and answered, which tools ran, the cards and reports, and what it used', async () => {
    const a = app([
      callTool('find_order', { no: 4 }),
      callTool('set_status', { no: 4, status: 'Ready' }), callTool('broken', {}),
      callTool('make_report', { title: 'Order 4', sections: [{ kind: 'text', markdown: 'Ready.' }] }),
      say('Order 4 is ready, and here is a report. Call 98765 43210 if needed.'),
    ])
    const out = await chat(a.teovo, 'move order 4 on, my number is 98765 43210')
    expect(a.events).toHaveLength(1)
    const e = a.events[0]!
    expect(e).toMatchObject({
      threadId: out.threadId, status: 'done', joined: [], models: ['gemini-test'],
      // A tool's error message counts as outside text (it can repeat record data).
      outside: ['tool error'],
      tools: [{ name: 'find_order', input: { no: 4 }, ok: true }, { name: 'set_status', input: { no: 4, status: 'Ready' }, ok: true }, { name: 'broken', input: {}, ok: false }],
      cards: [{ kind: 'set_status', title: 'Order #4 → Ready', applied: true }],
      reports: [{ title: 'Order 4', version: 1 }],
    })
    expect(e.question).not.toContain('98765')   // hidden like the run log
    expect(e.answer).toContain('Order 4 is ready')
    expect(e.answer).not.toContain('98765')
    expect(e.used.messages).toBe(1)
    expect(e.ms).toBeGreaterThanOrEqual(0)
  })

  it('a hook that throws goes to on.error and the reply is unaffected', async () => {
    const a = app([say('Hi.')], { on: { reply: () => { throw new Error('analytics down') }, error: (e) => { errs.push(e) } } })
    const errs: unknown[] = []
    const out = await chat(a.teovo, 'hello')
    expect(out.text).toBe('Hi.')
    expect(String(errs[0])).toContain('analytics down')
  })

  it('a reply that failed says so', async () => {
    const a = app([])
    await chat(a.teovo, 'hello')
    expect(a.events[0]).toMatchObject({ status: 'failed', answer: expect.any(String) })
  })
})
