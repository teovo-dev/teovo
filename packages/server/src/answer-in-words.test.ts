// Gemini ends its look-ups with no words in two ways: it calls suggest_follow_ups with them (and the reply used to
// stop there), and it calls a tool even when told to use none (after a step limit). Both used to need, or defeat, the
// ask for words at the end.
import type { ModelMessage } from 'ai'
import { callTool, chat, say, scriptedModel } from '@teovo/server/testing'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant, inWords } from './assistant'
import { memoryStorage } from './storage'
import { defineTool, type Identity } from './tools'

const u1: Identity = { tenantId: 't', userId: 'u1', role: 'owner' }
const find = defineTool({ name: 'find_place', kind: 'read', description: 'Find a place', input: z.object({ q: z.string() }), run: ({ q }) => ({ name: q, found: true }) })

describe('follow-ups with no words yet', () => {
  it('carry the reply on to its words, with no ask at the end', async () => {
    const model = scriptedModel([
      callTool('find_place', { q: 'Brazil' }),
      callTool('suggest_follow_ups', { questions: ['What else does Brazil export?'] }),
      say('Brazil exports soybeans and iron ore.'),
    ])
    const teovo = createAssistant({ identify: () => u1, asUser: () => null, instructions: 'Help.', storage: memoryStorage(), models: [model], tools: [find] })
    const r = await chat(teovo, "what are Brazil's main exports?")
    expect(r.text).toBe('Brazil exports soybeans and iron ore.')
    expect(model.doStreamCalls).toHaveLength(3)
    expect(model.doStreamCalls.every((c) => (c.tools ?? []).length > 0)).toBe(true)
    expect(JSON.stringify(model.doStreamCalls)).not.toContain('Answer my last message in words now')
  })

  it('still end the reply when they come with its words', async () => {
    const both = { parts: [...say('Brazil exports soybeans.').parts, ...callTool('suggest_follow_ups', { questions: ['And coffee?'] }).parts] }
    const model = scriptedModel([both, say('never asked')])
    const teovo = createAssistant({ identify: () => u1, asUser: () => null, instructions: 'Help.', storage: memoryStorage(), models: [model], tools: [find] })
    const r = await chat(teovo, "what does Brazil export?")
    expect(r.text).toBe('Brazil exports soybeans.')
    expect(model.doStreamCalls).toHaveLength(1)
  })
})

describe('inWords', () => {
  it('tells tool calls and results in words, keeping the rest', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'Which countries speak Portuguese?' },
      { role: 'assistant', content: [{ type: 'text', text: 'Looking.' }, { type: 'tool-call', toolCallId: 'a', toolName: 'find_place', input: { q: 'Brazil' } }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'a', toolName: 'find_place', output: { type: 'json', value: { name: 'Brazil' } } }] },
      { role: 'user', content: 'Answer my last message in words now.' },
    ]
    const out = inWords(messages)
    expect(JSON.stringify(out)).not.toMatch(/"type":"tool-(call|result)"/)
    expect(out[1]).toEqual({ role: 'assistant', content: 'Looking.\n[You called find_place with {"q":"Brazil"}]' })
    // The tool's result and the ask both come from the user's side, so they join into one turn.
    expect(out[2]).toEqual({ role: 'user', content: '[From the app: find_place returned {"name":"Brazil"}]\nAnswer my last message in words now.' })
    expect(out).toHaveLength(3)
  })
})
