import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { createAssistant, type AssistantConfig } from './assistant'
import { openKey, sealKey } from './keys'
import { memoryStorage } from './storage'
import { chat, say, scriptedModel } from './testing'
import type { Identity } from './tools'

const SECRET = 'a-very-long-secret-for-the-tests-0123456789'
const usage = { inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }

describe('sealing a key', () => {
  it('opens only with the same secret and tenant', async () => {
    const sealed = await sealKey(SECRET, 'shop', { provider: 'google', apiKey: 'AIza-real-key-1234', setAt: 'now' })
    expect(sealed).not.toContain('AIza')
    expect(await openKey(SECRET, 'shop', sealed)).toMatchObject({ apiKey: 'AIza-real-key-1234' })
    expect(await openKey(SECRET, 'other-shop', sealed)).toBeNull()
    expect(await openKey(`${SECRET}x`, 'shop', sealed)).toBeNull()
    expect(await openKey(SECRET, 'shop', 'v1:bad:data')).toBeNull()
  })
})

describe('a tenant\'s own model key', () => {
  function app(extra: Partial<AssistantConfig> = {}) {
    let who: Identity = { tenantId: 'shop', userId: 'nisha', role: 'owner' }
    const storage = memoryStorage()
    const keysSeen: string[] = []
    const ownModel = (apiKey: string) => new MockLanguageModelV4({
      modelId: 'tenant-flash', provider: 'tenant-google',
      doGenerate: async () => { if (apiKey.startsWith('bad')) throw Object.assign(new Error('API key not valid'), { statusCode: 400 }); return { content: [{ type: 'text', text: 'OK' }], finishReason: { unified: 'stop', raw: undefined }, usage, warnings: [] } as never },
      doStream: async () => { keysSeen.push(apiKey); return scriptedModel([say('Answered on your own key.')]).doStream({} as never) },
    })
    const held: string[] = []
    const settled: string[] = []
    const teovo = createAssistant({
      identify: () => who, asUser: () => null, instructions: 'Help.', storage, tools: [],
      models: [scriptedModel([say('Answered on the app\'s key.'), say('Back on the app\'s key.')], { modelId: 'app-flash' })],
      tenantKeys: { secret: SECRET, providers: { google: { label: 'Google Gemini', models: (k) => [ownModel(k)] } } },
      spend: { hold: 1, reserve: ({ runId }) => { held.push(runId); return true }, settle: ({ runId }) => { settled.push(runId) } },
      ...extra,
    })
    const call = (method: string, body?: unknown) => teovo.fetch(new Request('https://a.test/settings/model-key', { method, ...(body ? { body: JSON.stringify(body) } : {}) }))
    return { teovo, storage, keysSeen, held, settled, call, as: (i: Identity) => { who = i } }
  }

  it('is checked, stored sealed, shown only by its last 4 characters, used for replies with no app spend, and removed', async () => {
    const a = app()
    expect((await chat(a.teovo, 'hi')).text).toBe('Answered on the app\'s key.')
    expect(a.held).toHaveLength(1)
    expect(await (await a.call('GET')).json()).toEqual({ key: null, providers: [{ id: 'google', label: 'Google Gemini' }] })

    expect(await (await a.call('PUT', { provider: 'openai', apiKey: 'sk-123456789' })).json()).toEqual({ error: 'Choose a provider: Google Gemini.' })
    const refused = await a.call('PUT', { provider: 'google', apiKey: 'bad-key-123456' })
    expect([refused.status, ((await refused.json()) as { error: string }).error]).toEqual([422, expect.stringContaining('The provider refused this key')])
    expect(await a.storage.tenantKey!('shop')).toBeNull()

    const saved = await a.call('PUT', { provider: 'google', apiKey: ' AIza-tenant-key-9876 ' })
    const body = await saved.text()
    expect(body).not.toContain('AIza')
    expect(JSON.parse(body).key).toMatchObject({ provider: 'google', label: 'Google Gemini', last4: '9876' })
    expect(await a.storage.tenantKey!('shop')).toMatch(/^v1:/)

    expect((await chat(a.teovo, 'hello')).text).toBe('Answered on your own key.')
    expect(a.keysSeen).toEqual(['AIza-tenant-key-9876'])
    expect(a.held).toHaveLength(1)   // the tenant paid: nothing held from the app's wallet

    expect((await a.call('DELETE')).status).toBe(200)
    expect((await chat(a.teovo, 'and now?')).text).toBe('Back on the app\'s key.')
  })

  it('with long runs too: the tenant\'s key answers and the app\'s wallet is neither held nor settled', async () => {
    const a = app({ runs: { asUser: () => null, pollMs: 5, flushMs: 5 } })
    await a.call('PUT', { provider: 'google', apiKey: 'AIza-tenant-key-9876' })
    expect((await chat(a.teovo, 'hello')).text).toBe('Answered on your own key.')
    expect(a.held).toEqual([])
    expect(a.settled).toEqual([])
  })

  it('only admins, and only when the app takes keys', async () => {
    const a = app()
    a.as({ tenantId: 'shop', userId: 'ravi', role: 'staff' })
    expect((await a.call('GET')).status).toBe(403)
    const off = createAssistant({ identify: () => ({ tenantId: 'shop', userId: 'n', role: 'owner' }), asUser: () => null, instructions: '', storage: memoryStorage(), tools: [], models: [scriptedModel([])] })
    expect((await off.fetch(new Request('https://a.test/settings/model-key'))).status).toBe(404)
    expect(() => createAssistant({ identify: () => null, asUser: () => null, instructions: '', storage: memoryStorage(), tools: [], models: [scriptedModel([])], tenantKeys: { secret: 'short', providers: {} } })).toThrow('at least 32 characters')
  })
})

describe('rotating the secret', () => {
  it('opens keys sealed with the old secret, and seals them again with the new one', async () => {
    const NEW = 'a-brand-new-secret-for-the-tests-9876543210'
    const storage = memoryStorage()
    await storage.setTenantKey!('shop', await sealKey(SECRET, 'shop', { provider: 'google', apiKey: 'AIza-old-sealed-1234', setAt: 'then' }))
    const seen: string[] = []
    const make = (secret: string | string[]) => createAssistant({
      identify: () => ({ tenantId: 'shop', userId: 'nisha', role: 'owner' }), asUser: () => null, instructions: 'Help.', storage, tools: [],
      models: [scriptedModel([say('app')])],
      tenantKeys: { secret, providers: { google: { models: (k) => { seen.push(k); return [scriptedModel([say('own')])] } } } },
    })
    const r = await chat(make([NEW, SECRET]), 'hi')
    expect(r.text).toBe('own')
    expect(seen).toEqual(['AIza-old-sealed-1234'])
    const stored = (await storage.tenantKey!('shop'))!
    expect(await openKey(NEW, 'shop', stored)).toMatchObject({ apiKey: 'AIza-old-sealed-1234' })
    expect(await openKey(SECRET, 'shop', stored)).toBeNull()
    expect((await chat(make(NEW), 'hi again')).text).toBe('own')   // the old secret can go now
  })

  it('refuses a short secret in the list', () => {
    expect(() => createAssistant({
      identify: () => null, asUser: () => null, instructions: 'Help.', storage: memoryStorage(), tools: [], models: [scriptedModel([])],
      tenantKeys: { secret: [SECRET, 'short'], providers: {} },
    })).toThrow(/at least 32/)
  })
})
