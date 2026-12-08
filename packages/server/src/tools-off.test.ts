import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant } from './assistant'
import { memoryStorage } from './storage'
import { callTool, chat, scriptedModel, type Step } from './testing'
import { defineTool } from './tools'

const usage = { inputTokens: { total: 0, noCache: 0, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 0, text: 0, reasoning: undefined } }
/** What gemini-3.8-flash sometimes does with tools off: writes the answer, then calls suggest_follow_ups anyway. */
const answerAndCall = (text: string): Step => ({ parts: [
  { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' },
  { type: 'tool-input-start', id: 'f1', toolName: 'suggest_follow_ups' }, { type: 'tool-input-delta', id: 'f1', delta: '{"questions":["And Kabir?"]}' }, { type: 'tool-input-end', id: 'f1' },
  { type: 'tool-call', toolCallId: 'f1', toolName: 'suggest_follow_ups', input: '{"questions":["And Kabir?"]}' },
  { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
] as LanguageModelV4StreamPart[] })

describe('a model that calls a tool when tools are off', () => {
  it('the last step of a reply still answers with its words, instead of failing the reply', async () => {
    const model = scriptedModel([callTool('owed', {}), answerAndCall('Riya owes ₹880.')])
    const teovo = createAssistant({
      identify: () => ({ tenantId: 't', userId: 'u', role: 'owner' }), asUser: () => null, instructions: 'Help.', storage: memoryStorage(), models: [model],
      tools: [defineTool({ name: 'owed', kind: 'read', description: 'Money owed', input: z.object({}), run: () => ({ riya: 880 }) })],
      replyLimits: { steps: 2 },
    })
    const out = await chat(teovo, 'what does Riya owe?')
    expect(model.doStreamCalls[1]!.toolChoice).toEqual({ type: 'none' })   // the last step: tools off
    expect(out.text).toBe('Riya owes ₹880.')
    expect(JSON.stringify(out)).not.toContain('could not finish')
  })
})
