import { describe, expect, it } from 'vitest'
import { createAssistant } from './assistant'
import { memoryStorage } from './storage'
import { say, scriptedModel } from './testing'
import type { Identity } from './tools'

const nisha: Identity = { tenantId: 'shop', userId: 'nisha', role: 'owner' }
const ravi: Identity = { tenantId: 'shop', userId: 'ravi', role: 'staff' }

describe('routes a page (or a script) can call again and again', () => {
  it('suggestions and completions run the app’s queries at most every few seconds per person, never shared', async () => {
    let suggested = 0, completed = 0, checked = 0
    let who = nisha
    const teovo = createAssistant({
      identify: () => who, asUser: () => ({}), instructions: 'Help.', storage: memoryStorage(), tools: [], models: [scriptedModel([say('hi')])],
      suggestions: ({ identity }) => { suggested++; return { suggestions: [`Hello ${identity.userId}`] } },
      nudges: [{ name: 'unpaid', check: () => { checked++; return { label: '3 unpaid', ask: 'Who has not paid?' } } }],
      completions: ({ identity }) => { completed++; return [`Customer of ${identity.userId}`] },
    })
    const get = async (path: string) => (await teovo.fetch(new Request(`https://a.test/api/assistant/${path}`))).json() as Promise<any>
    for (let i = 0; i < 20; i++) { await get('suggestions?path=/orders'); await get('completions') }
    expect([suggested, checked, completed]).toEqual([1, 1, 1])
    await get('suggestions?path=/customers')   // another page is its own question
    expect(suggested).toBe(2)
    who = ravi   // another person never gets Nisha's answer
    expect((await get('suggestions?path=/orders')).suggestions).toEqual(['Hello ravi'])
    expect((await get('completions')).words).toEqual(['Customer of ravi'])
  })
})
