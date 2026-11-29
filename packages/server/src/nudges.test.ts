import { describe, expect, it } from 'vitest'
import { createAssistant, type AssistantConfig } from './assistant'
import { memoryStorage } from './storage'
import { chat, say, scriptedModel } from './testing'
import type { Identity } from './tools'

const nisha: Identity = { tenantId: 'shop', userId: 'nisha', role: 'owner' }
const chipsOf = async (teovo: ReturnType<typeof createAssistant>) => (await (await teovo.fetch(new Request('https://a.test/suggestions?path=/'))).json()) as { suggestions: string[]; nudges?: { id: string; label: string; ask: string; from: string }[] }

function app(extra: Partial<AssistantConfig>, replies = 0) {
  const storage = memoryStorage()
  const teovo = createAssistant({ identify: () => nisha, asUser: () => ({ as: 'nisha' }), instructions: 'Help.', storage, tools: [], models: [scriptedModel(Array.from({ length: replies }, () => say('Here.')))], ...extra })
  return { teovo, storage }
}

describe('nudges: chips from data checks and from habits', () => {
  it('runs the checks as the person; one that finds nothing, fails or is slow is left out', async () => {
    let dbSeen: unknown
    const errors: unknown[] = []
    const { teovo } = app({
      suggestions: () => ({ suggestions: ['What sold best?'] }),
      on: { error: (e) => errors.push(e) },
      nudges: [
        { name: 'unpaid', check: ({ db }) => { dbSeen = db; return { label: '3 orders unpaid for 5+ days', ask: 'Show orders unpaid for more than 5 days' } } },
        { name: 'stock', check: () => null },
        { name: 'broken', check: () => { throw new Error('db down') } },
        { name: 'slow', check: () => new Promise((r) => setTimeout(() => r({ label: 'late', ask: 'late' }), 5000)) },
      ],
    })
    const out = await chipsOf(teovo)
    expect(out.suggestions).toEqual(['What sold best?'])
    expect(out.nudges).toEqual([{ id: 'check:unpaid', label: '3 orders unpaid for 5+ days', ask: 'Show orders unpaid for more than 5 days', from: 'check' }])
    expect(dbSeen).toEqual({ as: 'nisha' })
    expect(errors).toHaveLength(1)
  }, 8000)

  it('habits: questions this person asked at least twice become chips', async () => {
    const { teovo } = app({ habits: true }, 4)
    await chat(teovo, 'What is running low?')
    await chat(teovo, 'what is running low')
    await chat(teovo, 'Who owes money?')
    expect((await chipsOf(teovo)).nudges).toEqual([{ id: 'habit:what is running low', label: 'what is running low', ask: 'what is running low', from: 'habit' }])
  })

  it('off by default: no nudges', async () => {
    const { teovo } = app({ suggestions: () => ({ suggestions: ['Hi'] }) })
    expect((await chipsOf(teovo)).nudges).toBeUndefined()
  })
})
