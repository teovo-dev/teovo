// What the app's screens can do against what the chat can do (decision 0007): the rule, screens[].actions, the
// noDeniedFeatures check, coverage and the panel's screens route.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createAssistant, REACH_RULE, type AssistantConfig } from './assistant'
import { deniesFeature, noDeniedFeatures } from './checks'
import { coverageOf } from './coverage'
import type { ScreenInfo } from './screens'
import { memoryStorage } from './storage'
import { callTool, chat, say, scriptedModel, type Step } from './testing'
import { defineTool, type Identity } from './tools'

const sample = defineTool({
  name: 'add_sample_orders', kind: 'propose', roles: ['owner'], description: 'Prepare adding sample orders to try the app with.', input: z.object({}),
  run: () => ({ kind: 'add_sample_orders', title: 'Add 5 sample orders', payload: {} }),
})
const payment = defineTool({
  name: 'record_payment', kind: 'propose', description: 'Record a payment', input: z.object({ amount: z.number() }),
  run: ({ amount }) => ({ kind: 'record_payment', title: `Payment ₹${amount}`, payload: { amount } }),
})
const settings: ScreenInfo = {
  path: '/settings', title: 'Settings', description: 'the shop\'s settings',
  actions: [
    { label: 'Add sample orders', tool: 'add_sample_orders', controls: ['Load samples'] },
    { label: 'Change password', onScreen: true },
    { label: 'Export everything' },
  ],
}
const owner: Identity = { tenantId: 't', userId: 'u', role: 'owner' }
const staff: Identity = { tenantId: 't', userId: 's', role: 'staff' }

function app(steps: Step[], extra: Partial<AssistantConfig> = {}, who: Identity = owner) {
  const storage = memoryStorage()
  const model = scriptedModel(steps)
  const refused: { name: string; attempt: number; final: boolean }[] = []
  const teovo = createAssistant({
    identify: () => who, asUser: () => null, tools: [sample, payment], instructions: 'Help.', storage, models: [model],
    screens: [{ path: '/dashboard', title: 'Dashboard' }, settings], cards: { add_sample_orders: { apply: () => ({ undo: {} }), undo: () => {} } },
    on: { check: ({ name, attempt, final }) => refused.push({ name, attempt, final }) }, ...extra,
  })
  const system = () => JSON.stringify(model.doStreamCalls.at(-1)!.prompt[0])
  return { teovo, model, storage, refused, system }
}

describe('honest answers: the model knows the app only through its tools', () => {
  it('tells the model never to deny a feature, and to offer the screen instead', async () => {
    const s = app([say('Hi.')])
    await chat(s.teovo, 'hello')
    expect(s.system()).toContain(JSON.stringify(REACH_RULE).slice(1, -1))
    expect(s.system()).toContain('Never say the app has no such feature')
  })

  it('says it without screens too, pointing to the app\'s screens in general', async () => {
    const s = app([say('Hi.')], { screens: [] })
    await chat(s.teovo, 'hello')
    expect(s.system()).toContain('say you cannot do it from this chat, and that they may find it on the app')
    expect(s.system()).not.toContain('open_screen')
  })
})

describe('screens[].actions', () => {
  it('lists each action with how to do it, for the roles that have it', async () => {
    const s = app([say('Hi.')])
    await chat(s.teovo, 'hello')
    expect(s.system()).toContain('- Settings: /settings (the shop\'s settings); can: Add sample orders [tool add_sample_orders], Change password [on screen only], Export everything [on screen only]')
    expect(s.system()).toContain('do one marked with a tool by calling that tool (from any screen)')

    // Staff can't use the owner-only tool, so its action isn't theirs; the screen's other actions are.
    const st = app([say('Hi.')], {}, staff)
    await chat(st.teovo, 'hello')
    expect(st.system()).toContain('- Settings: /settings (the shop\'s settings); can: Change password [on screen only], Export everything [on screen only]')
  })

  it('shows an action as on the screen when the tenant switched its tool off', async () => {
    const s = app([say('Hi.')])
    await s.storage.saveTenantSettings('t', { enabled: true, toolsOff: ['add_sample_orders'] })
    await chat(s.teovo, 'hello')
    expect(s.system()).toContain('can: Add sample orders [on screen only]')
  })

  it('says nothing about actions when no screen lists any', async () => {
    const s = app([say('Hi.')], { screens: [{ path: '/dashboard', title: 'Dashboard' }] })
    await chat(s.teovo, 'hello')
    expect(s.system()).not.toContain('can: ')
    expect(s.system()).not.toContain('After "can:"')
  })

  it('does an action with its tool from another screen, as a card', async () => {
    const s = app([callTool('add_sample_orders', {}), say('Five sample orders are ready to confirm.')])
    const out = await chat(s.teovo, 'add some dummy data so I can test', { page: { path: '/dashboard', title: 'Dashboard' } })
    expect(out.cards.map((c) => c.title)).toEqual(['Add 5 sample orders'])
  })

  it('refuses a list that names a tool the assistant lacks, or gives both tool and onScreen', () => {
    const make = (actions: ScreenInfo['actions']) => () => createAssistant({ identify: () => owner, asUser: () => null, tools: [sample], models: [scriptedModel([say('x')])], instructions: '', storage: memoryStorage(), screens: [{ path: '/settings', title: 'Settings', actions }] })
    expect(make([{ label: 'Add sample orders', tool: 'add_samples' }])).toThrow('createAssistant: screen /settings action "Add sample orders" names tool "add_samples", which is not one of the assistant\'s tools')
    expect(make([{ label: 'Add sample orders', tool: 'add_sample_orders', onScreen: true }])).toThrow('has both tool and onScreen')
    expect(make([{ label: 'Sign out', onScreen: true }, { label: 'sign out', onScreen: true }])).toThrow('is listed twice')
    expect(make([{ label: 'Add sample orders', tool: 'add_sample_orders' }])).not.toThrow()
  })
})

describe('noDeniedFeatures', () => {
  it('catches the ways a model says the app lacks something', () => {
    for (const t of [
      'Unfortunately, there isn\'t a built-in feature to generate dummy data in bulk.',
      'There is no option to load sample data.',
      'There\'s no such setting.',
      'The app doesn\'t support bulk imports.',
      'This app does not have a dark mode.',
      'Exporting is not supported in this app.',
      'That is not a feature of the app.',
      'Scoops doesn\'t offer a feature like that.',
      'There is no way to pause online orders.',
    ]) expect(deniesFeature(t), t).toBe(true)
  })

  it('lets through what is about the chat, data that isn\'t there, and quotes', async () => {
    for (const t of [
      'I can\'t do that from this chat. The Settings screen has it: shall I open it?',
      'I don\'t have a tool for that here, but you can do it on Settings.',
      'There is no order #999.',
      'Riya has no orders this week.',
      'There are no unpaid orders.',
      'No customer by that name.',
    ]) expect(deniesFeature(t), t).toBe(false)
    const r = await noDeniedFeatures.check({ text: 'The note says "the app doesn\'t support refunds".', question: '', cards: [], toolCalls: [], attempt: 0, documents: [] }, {} as never)
    expect(r).toBeNull()
  })

  it('has the model say it again once, then lets the reply through rather than fail it', async () => {
    const s = app([
      say('There isn\'t a built-in feature to generate dummy data in bulk.'),
      say('There is still no feature for that.'),
    ], { checks: [noDeniedFeatures] })
    const out = await chat(s.teovo, 'add some dummy data everywhere')
    expect(s.refused).toEqual([{ name: 'no-denied-features', attempt: 0, final: false }])
    expect(out.text).toBe('There is still no feature for that.')
    // The model was told why, and what to say instead.
    expect(JSON.stringify(s.model.doStreamCalls[1]!.prompt)).toContain('Say you cannot do it from this chat (not that the app cannot)')
  })

  it('is asked for by the audit when the app has screens', () => {
    const s = app([say('x')])
    expect(s.teovo.audit().map((f) => f.rule)).toContain('no-denied-features-check')
    expect(app([say('x')], { checks: [noDeniedFeatures] }).teovo.audit().map((f) => f.rule)).not.toContain('no-denied-features-check')
  })
})

describe('coverage', () => {
  it('reports actions with neither a tool nor onScreen, screens with no list, and propose tools on no screen', () => {
    const found = app([say('x')]).teovo.coverage()
    expect(found).toEqual([
      { level: 'check', rule: 'screen-without-actions', screen: '/dashboard', message: 'Screen Dashboard (/dashboard) lists no actions: the model doesn\'t know what its buttons do. List them in actions, each with its tool or onScreen: true.' },
      { level: 'gap', rule: 'action-without-tool', screen: '/settings', subject: 'Export everything', message: '"Export everything" on Settings (/settings) can\'t be done from the chat. Give it the tool that does it, or onScreen: true if it belongs on the screen only.' },
      { level: 'check', rule: 'tool-on-no-screen', subject: 'record_payment', message: 'Propose tool "record_payment" is no screen\'s action. Add it to the actions of the screen whose button does the same, so the list stays whole.' },
    ])
  })

  it('finds nothing when every action is covered', () => {
    expect(coverageOf({ tools: [sample], screens: [{ path: '/settings', title: 'Settings', actions: [{ label: 'Add sample orders', tool: 'add_sample_orders' }, { label: 'Sign out', onScreen: true }] }] })).toEqual([])
    expect(coverageOf({ tools: [sample] })).toEqual([])
  })
})

describe('POST …/screens: the panel\'s development check', () => {
  const post = (teovo: { fetch: (r: Request) => Promise<Response> }, path: string) =>
    teovo.fetch(new Request('https://teovo.test/api/assistant/screens', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path }) })).then(async (r) => ({ status: r.status, body: await r.json() }))

  it('gives the screen a path is on, with the actions this person has and how each is done', async () => {
    const s = app([say('x')])
    expect(await post(s.teovo, '/settings?tab=x')).toEqual({ status: 200, body: { screen: { path: '/settings', title: 'Settings', listed: true, actions: [
      { label: 'Add sample orders', controls: ['Load samples'], how: 'tool' },
      { label: 'Change password', how: 'screen' },
      { label: 'Export everything', how: 'none' },
    ] } } })
    expect((await post(s.teovo, '/dashboard')).body).toEqual({ screen: { path: '/dashboard', title: 'Dashboard', listed: false, actions: [] } })
    expect((await post(s.teovo, '/nowhere')).body).toEqual({ screen: null })
  })

  it('leaves out actions and screens the role doesn\'t have, and refuses when signed out', async () => {
    const st = app([say('x')], { screens: [settings, { path: '/admin', title: 'Admin', roles: ['owner'] }] }, staff)
    expect((await post(st.teovo, '/settings')).body.screen.actions.map((a: { label: string }) => a.label)).toEqual(['Change password', 'Export everything'])
    expect((await post(st.teovo, '/admin')).body).toEqual({ screen: null })
    const out = createAssistant({ identify: () => null, asUser: () => null, tools: [], models: [scriptedModel([say('x')])], instructions: '', storage: memoryStorage(), screens: [settings].map((x) => ({ ...x, actions: [] })) })
    expect((await post(out, '/settings')).status).toBe(401)
  })
})
