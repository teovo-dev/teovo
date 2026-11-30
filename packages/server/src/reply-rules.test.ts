import { chat, say, scriptedModel } from '@teovo/server/testing'
import { describe, expect, it } from 'vitest'
import { createAssistant } from './assistant'
import { memoryStorage } from './storage'

describe('replyRules', () => {
  it('goes beside the last message for the model only: not in the system prompt, not in earlier messages, never stored', async () => {
    const storage = memoryStorage()
    const model = scriptedModel([say('Hello.'), say('Two orders.')])
    const seen: string[] = []
    const teovo = createAssistant({
      identify: () => ({ tenantId: 't', userId: 'u', role: 'owner' }), asUser: () => null, storage, models: [model], tools: [],
      instructions: 'You help a bakery.',
      replyRules: ({ text }) => { seen.push(text); return 'One sentence. No lists.' },
    })
    const first = await chat(teovo, 'hi')
    await chat(teovo, 'how many orders?', { threadId: first.threadId! })
    const prompt = model.doStreamCalls[1]!.prompt as { role: string; content: unknown }[]
    expect(JSON.stringify(prompt[0])).toContain('You help a bakery.')
    expect(JSON.stringify(prompt[0])).not.toContain('One sentence. No lists.')
    const users = prompt.filter((m) => m.role === 'user').map((m) => JSON.stringify(m.content))
    expect(users).toHaveLength(2)
    expect(users[0]).not.toContain('One sentence')
    expect(users[1]).toContain('[From the app, not the user: how to write your reply]\\nOne sentence. No lists.')
    expect(users[1]!.indexOf('One sentence')).toBeLessThan(users[1]!.indexOf('how many orders?'))
    expect(seen).toEqual(['hi', 'how many orders?'])
    expect(JSON.stringify(await storage.listMessages(first.threadId!))).not.toContain('One sentence')
  })

  it('leaves the messages as they are when there are none', async () => {
    const model = scriptedModel([say('Hello.')])
    const teovo = createAssistant({ identify: () => ({ tenantId: 't', userId: 'u', role: 'owner' }), asUser: () => null, storage: memoryStorage(), models: [model], tools: [], instructions: 'Help.' })
    await chat(teovo, 'hi')
    expect(JSON.stringify(model.doStreamCalls[0]!.prompt)).not.toContain('how to write your reply')
  })
})
