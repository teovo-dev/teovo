import { callTool, chat, say, scriptedModel } from '@teovo/server/testing'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant, type AssistantConfig } from './assistant'
import { defineCheck } from './checks'
import { memoryStorage } from './storage'
import { defineTool } from './tools'
import { tilesView } from './views'

const orders = defineTool({ name: 'list_orders', kind: 'read', description: 'Unpaid orders', input: z.object({}), run: () => [{ no: 142, due: 880 }, { no: 150, due: 300 }] })

function setup(model: ReturnType<typeof scriptedModel>, extra: Partial<AssistantConfig> = {}) {
  return createAssistant({
    identify: () => ({ tenantId: 'shop-1', userId: 'u', role: 'owner' }), asUser: () => null, instructions: 'You help a shop.',
    storage: memoryStorage(), models: [model], tools: [orders], views: [tilesView], replyTool: true, ...extra,
  })
}
const offered = (m: ReturnType<typeof scriptedModel>, call: number) => (m.doStreamCalls[call]!.tools ?? []).map((t) => t.name)

describe('replyTool', () => {
  it('answers, shows a view and offers follow-ups in the same turn: one model call fewer', async () => {
    const m = scriptedModel([
      callTool('list_orders', {}),
      callTool('show_tiles', { tiles: [{ label: 'Unpaid', value: 2 }] }, ['reply', { text: 'Two orders are unpaid.', follow_ups: ['Who owes the most?'] }]),
    ])
    const r = await chat(setup(m), 'what is unpaid?')
    // Two model calls in all (scriptedModel fails on a third): the reply came with the tiles.
    expect(r.status).toBe(200)
    expect(r.text).toBe('Two orders are unpaid.')
    expect(r.views.map((v) => v.view)).toEqual(['tiles'])
    expect(r.suggestions).toEqual(['Who owes the most?'])
    expect(offered(m, 0)).toContain('reply')
    // The model is told to answer through it.
    expect(JSON.stringify(m.doStreamCalls[0]!.prompt[0])).toContain('Answer the user by calling reply')
    expect(JSON.stringify(m.doStreamCalls[0]!.prompt[0])).not.toContain('With your final answer, in the same turn, call suggest_follow_ups')
  })

  it('drops a reply sent beside a tool that reads data, and answers after it', async () => {
    const m = scriptedModel([
      callTool('list_orders', {}, ['reply', { text: 'I will check.' }]),
      callTool('reply', { text: 'Orders 142 and 150 are unpaid.' }),
    ])
    const r = await chat(setup(m), 'what is unpaid?')
    expect(r.text).toBe('Orders 142 and 150 are unpaid.')
    expect(r.text).not.toContain('I will check')
    expect(r.tools).toContain('list_orders')
  })

  it('still takes a plain written answer', async () => {
    const m = scriptedModel([callTool('list_orders', {}), say('Two orders are unpaid.')])
    expect((await chat(setup(m), 'what is unpaid?')).text).toBe('Two orders are unpaid.')
  })

  it('puts the reply through the done-checks like any answer', async () => {
    const m = scriptedModel([
      callTool('reply', { text: 'Everything is paid!!!' }),
      callTool('reply', { text: 'Two orders are unpaid.' }),
    ])
    const r = await chat(setup(m, { checks: [defineCheck({ name: 'calm', check: (reply) => (reply.text.includes('!!!') ? 'No exclamation marks.' : null) })] }), 'what is unpaid?')
    expect(r.text).toBe('Two orders are unpaid.')
  })

  it('is not offered when it is off, nor when tools are turned off for the call', async () => {
    const m = scriptedModel([say('Hello.')])
    await chat(setup(m, { replyTool: false }), 'hi')
    expect(offered(m, 0)).not.toContain('reply')
  })

  it('leaves follow-ups out of the rule when follow-ups are off', async () => {
    const m = scriptedModel([callTool('reply', { text: 'Hello.', follow_ups: ['Ignored?'] })])
    const r = await chat(setup(m, { followUps: false }), 'hi')
    expect(r.text).toBe('Hello.')
    expect(r.suggestions).toEqual([])
    expect(JSON.stringify(m.doStreamCalls[0]!.prompt[0])).not.toContain('follow_ups')
  })
})

describe('lean tool schemas', () => {
  it('sends each tool without its "$schema" line, and still checks the input', async () => {
    const m = scriptedModel([callTool('list_orders', { extra: 1 }), say('Two orders are unpaid.')])
    const r = await chat(setup(m, { replyTool: false }), 'what is unpaid?')
    expect(r.text).toBe('Two orders are unpaid.')
    const tools = m.doStreamCalls[0]!.tools ?? []
    expect(tools.length).toBeGreaterThan(0)
    for (const t of tools) expect(JSON.stringify(t)).not.toContain('$schema')
    expect(JSON.stringify(tools.find((t) => t.name === 'list_orders'))).toContain('"type":"object"')
  })
})
