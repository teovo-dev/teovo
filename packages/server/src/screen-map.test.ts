// The screen map (decision 0008): buttons people see, reported by the panel, counted, and told to the model once
// they are the app's own.
import { describe, expect, it } from 'vitest'
import { createAssistant, type AssistantConfig } from './assistant'
import { cleanLabels } from './screen-map'
import type { ScreenInfo } from './screens'
import { memoryStorage } from './storage'
import { chat, say, scriptedModel } from './testing'
import type { Identity } from './tools'

const screens: ScreenInfo[] = [
  { path: '/dashboard', title: 'Dashboard' },
  { path: '/settings', title: 'Settings', actions: [{ label: 'Change password', onScreen: true }] },
  { path: '/orders/:no', title: 'Order' },
  { path: '/admin', title: 'Admin', roles: ['owner'] },
]
const person = (userId: string, role = 'owner'): Identity => ({ tenantId: 't', userId, role })

function app(extra: Partial<AssistantConfig> = {}) {
  const storage = memoryStorage()
  const model = scriptedModel(() => say('Hi.'))
  let as: Identity = person('u1')
  const teovo = createAssistant({ identify: () => as, asUser: () => null, tools: [], instructions: 'Help.', storage, models: [model], screens, ...extra })
  const report = async (who: Identity, path: string, controls: unknown) => {
    as = who
    const r = await teovo.fetch(new Request('https://teovo.test/api/assistant/screens/seen', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path, controls }) }))
    return { status: r.status, body: await r.json() as { kept: number } }
  }
  const list = async (who: Identity) => {
    as = who
    const r = await teovo.fetch(new Request('https://teovo.test/api/assistant/screens/seen'))
    return { status: r.status, body: await r.json() as { controls: { screen: string; label: string; people: number; records: number; told: boolean; hidden: boolean }[] } }
  }
  const hide = async (who: Identity, screen: string, label: string, hidden = true) => {
    as = who
    return (await teovo.fetch(new Request('https://teovo.test/api/assistant/screens/seen/hide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ screen, label, hidden }) }))).status
  }
  const system = async (who = person('u1')) => { as = who; await chat(teovo, 'hello'); return JSON.stringify(model.doStreamCalls.at(-1)!.prompt[0]) }
  return { teovo, storage, report, list, hide, system }
}

describe('cleanLabels', () => {
  it('keeps plain button words and drops what looks like data, declared labels and navigation', () => {
    expect(cleanLabels([
      'Demo data', ' Online   order page ', 'Change password', 'Cancel', 'Call 98765 43210', 'Pay ₹500', 'riya@example.com',
      'Remind 3 customers', 'One two three four five six seven', 'Demo data', 42, 'Load samples (beta)', 'A'.repeat(61), 'डेमो डेटा',
    ], new Set(['change password']))).toEqual(['Demo data', 'Online order page', 'Load samples (beta)', 'डेमो डेटा'])
    expect(cleanLabels('Demo data', new Set())).toEqual([])
  })
})

describe('the screen map', () => {
  it('keeps what people saw on a screen they may open, by its pattern and a hash of the record', async () => {
    const s = app()
    expect((await s.report(person('u1'), '/settings/', ['Demo data', 'Change password', 'Cancel'])).body).toEqual({ kept: 1 })
    expect((await s.report(person('u1'), '/orders/142', ['Send bill'])).body).toEqual({ kept: 1 })
    // Not a screen of the app, or not one this role may open: nothing is kept.
    expect((await s.report(person('u1'), '/nowhere', ['Demo data'])).body).toEqual({ kept: 0 })
    expect((await s.report(person('s1', 'staff'), '/admin', ['Purge'])).body).toEqual({ kept: 0 })
    const rows = await s.storage.listSeenControls!('t')
    expect(rows.map((r) => [r.screen, r.label, r.people, r.records])).toEqual(expect.arrayContaining([['/settings', 'Demo data', 1, 0], ['/orders/:no', 'Send bill', 1, 1]]))
    expect(JSON.stringify(rows)).not.toContain('142')
  })

  it('takes one report per person, screen and record in ten minutes', async () => {
    const s = app()
    expect((await s.report(person('u1'), '/settings', ['Demo data'])).body.kept).toBe(1)
    expect((await s.report(person('u1'), '/settings', ['Sync now'])).body.kept).toBe(0)
    expect((await s.report(person('u2'), '/settings', ['Sync now'])).body.kept).toBe(1)
  })

  it('tells the model a label once enough people saw it, and enough records on a screen with a record', async () => {
    const s = app()
    for (const u of ['u1', 'u2']) await s.report(person(u), '/settings', ['Demo data'])
    expect(await s.system()).not.toContain('Demo data')
    const fresh = app()   // a new server: the map is kept five minutes, so the third person is tried on a fresh one
    for (const u of ['u1', 'u2', 'u3']) await fresh.report(person(u), '/settings', ['Demo data'])
    for (const [u, no] of [['u1', '1'], ['u2', '1'], ['u3', '1']]) await fresh.report(person(u!), `/orders/${no}`, ['Send bill'])
    const sys = await fresh.system()
    expect(sys).toContain('- Settings: /settings; can: Change password [on screen only]; buttons seen there: \\"Demo data\\"')
    expect(sys).toContain('you cannot press them and do not know exactly what they do')
    // "Send bill" was seen by three people, but all on the same order: it may be that order's, so it isn't told.
    expect(sys).not.toContain('Send bill')
    for (const [u, no] of [['u1', '2'], ['u2', '3']]) await fresh.report(person(u!), `/orders/${no}`, ['Send bill'])
    expect((await fresh.list(person('u1'))).body.controls.find((c) => c.label === 'Send bill')).toMatchObject({ people: 3, records: 3, told: true })
  })

  it('lets admins see the map and hide a label from the model, recorded in the audit trail', async () => {
    const s = app()
    for (const u of ['u1', 'u2', 'u3']) await s.report(person(u), '/settings', ['Demo data'])
    expect((await s.list(person('s1', 'staff'))).status).toBe(403)
    expect(await s.hide(person('s1', 'staff'), '/settings', 'Demo data')).toBe(403)
    expect((await s.list(person('u1'))).body.controls).toEqual([expect.objectContaining({ screen: '/settings', label: 'Demo data', people: 3, told: true, hidden: false })])
    expect(await s.hide(person('u1'), '/settings', 'Demo data')).toBe(200)
    expect((await s.list(person('u1'))).body.controls[0]).toMatchObject({ told: false, hidden: true })
    expect(await s.system()).not.toContain('Demo data')
    expect(await s.hide(person('u1'), '/nowhere', 'Demo data')).toBe(400)
    const trail = await s.storage.listAudit!('t', { limit: 10 })
    expect(trail.map((e) => e.action)).toContain('screen-map.hidden')
  })

  it('drops a label from the map once the screen\'s actions name it', async () => {
    const s = app({ screens: [{ path: '/settings', title: 'Settings', actions: [{ label: 'Demo data', onScreen: true }] }] })
    expect((await s.report(person('u1'), '/settings', ['Demo data'])).body.kept).toBe(0)
    await s.storage.addSeenControls!({ tenantId: 't', userId: 'u9', screen: '/settings', record: '', labels: ['Demo data'] })
    expect((await s.list(person('u1'))).body.controls).toEqual([])
  })

  it('goes with a person\'s wipe, keeps nothing when off, and tells the model nothing with model: false', async () => {
    const s = app()
    await s.report(person('u1'), '/settings', ['Demo data'])
    await s.storage.wipe('t', 'u1')
    expect(await s.storage.listSeenControls!('t')).toEqual([])
    const off = app({ screenMap: false })
    expect((await off.report(person('u1'), '/settings', ['Demo data'])).body.kept).toBe(0)
    expect((await off.list(person('u1'))).status).toBe(501)
    const quiet = app({ screenMap: { model: false, people: 1 } })
    await quiet.report(person('u1'), '/settings', ['Demo data'])
    expect(await quiet.system()).not.toContain('Demo data')
    expect((await quiet.list(person('u1'))).body.controls[0]).toMatchObject({ label: 'Demo data', told: false })
  })
})
