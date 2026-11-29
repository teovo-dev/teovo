import { describe, expect, it } from 'vitest'
import { createAssistant, type AssistantConfig } from './assistant'
import { checkSections, tableCsv } from './reports'
import { memoryStorage } from './storage'
import { callTool, chat, say, scriptedModel, type Step } from './testing'
import type { Identity } from './tools'

const asha: Identity = { tenantId: 'site', userId: 'asha', role: 'owner' }
const sections = [
  { kind: 'text', title: 'Summary', markdown: 'Sales were **up 62%**.' },
  { kind: 'tiles', tiles: [{ label: 'Sales', value: 42820, format: 'money', change: 62 }] },
  { kind: 'table', title: 'Top products', table: { columns: [{ key: 'name', label: 'Product' }, { key: 'sold', label: 'Sold', format: 'number' }], rows: [{ name: 'Croissant', sold: 91 }, { name: '=HYPERLINK("x")', sold: 1 }] } },
]

function app(steps: Step[] | ((p: unknown, i: number) => Step), extra: Partial<AssistantConfig> = {}) {
  const storage = memoryStorage()
  let who = asha
  const model = scriptedModel(steps)
  const teovo = createAssistant({ identify: () => who, asUser: () => null, instructions: 'Help.', storage, tools: [], models: [model], reports: true, ...extra })
  const get = (path: string) => teovo.fetch(new Request(`https://a.test${path}`))
  return { teovo, storage, model, get, as: (i: Identity) => { who = i } }
}
const reportsIn = async (storage: ReturnType<typeof memoryStorage>, threadId: string) =>
  (await storage.listMessages(threadId)).flatMap((m) => m.parts.filter((p) => p.type === 'data-report')).map((p) => (p as { data: { id: string; firstId: string; version: number; title: string } }).data)

describe('reports', () => {
  it('saves a report the model wrote, shows it as a card, and opens it for its person only', async () => {
    const a = app([callTool('make_report', { title: 'Sales, week of 23 Nov', sections }), say('Here is your weekly report: sales, top products.')])
    const out = await chat(a.teovo, 'make me a weekly sales report')
    const [card] = await reportsIn(a.storage, out.threadId!)
    expect(card).toMatchObject({ title: 'Sales, week of 23 Nov', version: 1 })
    expect(JSON.stringify(a.model.doStreamCalls[1]!.prompt)).toContain(`Saved as report r:${card!.id.slice(0, 8)}`)
    const res = await a.get(`/reports/${card!.id}`)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.report.sections).toHaveLength(3)
    expect(body.report.sections[0]).toEqual({ kind: 'text', title: 'Summary', markdown: 'Sales were **up 62%**.' })
    expect(body.versions).toEqual([{ id: card!.id, version: 1, createdAt: expect.any(String) }])
    a.as({ ...asha, userId: 'ravi' })
    expect((await a.get(`/reports/${card!.id}`)).status).toBe(404)
  })

  it('a revision is a new version of the same report; the old one stays', async () => {
    const a = app((_p, i) => (i === 0 ? callTool('make_report', { title: 'Plan', sections: [{ kind: 'text', markdown: 'v1' }] })
      : i === 2 ? callTool('make_report', { title: 'Plan', revises: `r:${[...a.storage.reports.keys()][0]!.slice(0, 8)}`, sections: [{ kind: 'text', markdown: 'v2' }] })
      : say('ok')))
    const first = await chat(a.teovo, 'make a plan')
    await chat(a.teovo, 'change it', { threadId: first.threadId! })
    const [one, two] = await reportsIn(a.storage, first.threadId!)
    expect(two).toMatchObject({ firstId: one!.id, version: 2 })
    const body = await (await a.get(`/reports/${two!.id}`)).json()
    expect(body.versions.map((v: { version: number }) => v.version)).toEqual([1, 2])
    expect((await (await a.get(`/reports/${one!.id}`)).json()).report.sections[0].markdown).toBe('v1')
  })

  it('a table downloads as CSV, with formulas made harmless', async () => {
    const a = app([callTool('make_report', { title: 'Week', sections }), say('ok')])
    const out = await chat(a.teovo, 'report')
    const [card] = await reportsIn(a.storage, out.threadId!)
    const res = await a.get(`/reports/${card!.id}/csv?section=2`)
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="Top products.csv"')
    expect((await res.text()).replace(/^﻿/, '')).toBe('Product,Sold\r\nCroissant,91\r\n"\'=HYPERLINK(""x"")",1')
    expect((await a.get(`/reports/${card!.id}/csv?section=0`)).status).toBe(404)
  })

  it('tells the model what to fix in a bad section, keeps to the cap per reply, and to the cost the app allows', async () => {
    const bad = app([callTool('make_report', { title: 'x', sections: [{ kind: 'tiles' }] }), say('Sorry.')])
    await chat(bad.teovo, 'report')
    expect(JSON.stringify(bad.model.doStreamCalls[1]!.prompt)).toContain('Section 1 (tiles) needs 1 to 4 tiles.')
    const many = app([callTool('make_report', { title: 'a', sections: [{ kind: 'text', markdown: 'a' }] }), callTool('make_report', { title: 'b', sections: [{ kind: 'text', markdown: 'b' }] }), say('ok')], { reports: { perReply: 1 } })
    await chat(many.teovo, 'two reports')
    expect(many.storage.reports.size).toBe(1)
    expect(JSON.stringify(many.model.doStreamCalls[2]!.prompt)).toContain('at most 1 reports')
    const poor = app([callTool('make_report', { title: 'a', sections: [{ kind: 'text', markdown: 'a' }] }), say('Not enough credits.')], {
      reports: { cost: 5 }, spend: { hold: 1, reserve: () => 'No credits left.', settle: () => {} },
    })
    await chat(poor.teovo, 'report')
    expect(poor.storage.reports.size).toBe(0)
  })

  it('checks sections, and a wipe takes a person\'s reports', async () => {
    expect(checkSections([{ kind: 'text', markdown: 'ok', tiles: [{ label: 'x', value: 1 }] }])).toEqual({ sections: [{ kind: 'text', markdown: 'ok' }] })
    expect(checkSections([])).toHaveProperty('problem')
    expect(checkSections([{ kind: 'chart', chart: { type: 'bar', x: { key: 'd' }, series: [{ key: 'v', label: 'V' }], rows: [{ d: 'a', v: 'x' }] } }])).toHaveProperty('problem')
    expect(tableCsv({ columns: [{ key: 'a', label: 'A' }], rows: [{ a: -5 }, { a: '-5' }] })).toBe("A\r\n-5\r\n'-5")
    const a = app([callTool('make_report', { title: 'a', sections: [{ kind: 'text', markdown: 'a' }] }), say('ok')])
    await chat(a.teovo, 'report')
    await a.teovo.wipe('site', 'asha')
    expect(a.storage.reports.size).toBe(0)
  })
})
