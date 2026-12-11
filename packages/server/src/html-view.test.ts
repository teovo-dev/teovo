import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import type { UIMessage } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { createAssistant, type AssistantConfig } from './assistant'
import { auditConfig } from './audit'
import { checkMarkup, htmlView } from './html-view'
import { memoryStorage } from './storage'
import type { Identity } from './tools'

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
const s = (parts: unknown[]) => ({ stream: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p as LanguageModelV4StreamPart); c.close() } }) })
const fin = (unified: string) => ({ type: 'finish', finishReason: { unified, raw: undefined }, usage })
let n = 0
const draw = (data: unknown) => s([{ type: 'tool-call', toolCallId: `h-${++n}`, toolName: 'show_html', input: JSON.stringify(data) }, fin('tool-calls')])
const say = (t: string) => s([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: t }, { type: 'text-end', id: 't' }, fin('stop')])
const u1: Identity = { tenantId: 'shop-1', userId: 'u1', role: 'owner' }

const week = '<style>.d{display:grid;grid-template-columns:repeat(7,1fr);gap:4px}.d div{background:var(--tv-accent);height:20px}</style>' +
  '<div class="d"><div title="Mon"></div><div></div></div><a href="#mon">Monday</a>' +
  '<svg viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0"/></linearGradient></defs><rect fill="url(#g)" width="10" height="10"/></svg>' +
  '<img alt="dot" src="data:image/png;base64,iVBORw0KGgo=">' +
  '<details><summary>More</summary>Tuesday is busiest.</details><p>Priority one = high</p>'
const good = { title: 'Deliveries this week', summary: 'Two deliveries on Monday, none after.', height: 200, html: week, actions: [{ label: 'Show Monday', ask: 'Show Monday\'s deliveries' }] }

function setup(steps: ReturnType<typeof say>[], extra: Partial<AssistantConfig<null>> = {}) {
  const storage = memoryStorage()
  const model = new MockLanguageModelV4({ doStream: steps as never })
  const teovo = createAssistant<null>({ identify: () => u1, asUser: () => null, models: [model], instructions: 'Help.', storage, tools: [], html: true, ...extra })
  const chat = async (text: string) => {
    const res = await teovo.fetch(new Request('https://a.test/api/assistant/chat', { method: 'POST', body: JSON.stringify({ message: { id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text }] } satisfies UIMessage }) }))
    await res.text()
    return (await storage.listMessages(res.headers.get('x-teovo-thread')!)).at(-1)!
  }
  return { model, chat, storage }
}

describe('checkMarkup', () => {
  it('lets a drawing of HTML, CSS, SVG, #links and inline pictures through', () => {
    expect(checkMarkup(week)).toBeNull()
  })
  it.each([
    ['a script', '<script>fetch("https://x.test")</script>', /<script>/],
    ['a script, oddly written', '< SCRIPT >1</script>', /<script>/],
    ['a frame', '<iframe srcdoc="x"></iframe>', /<iframe>/],
    ['a form', '<form action="https://x.test"><b>x</b></form>', /<form>/],
    ['a button', '<button>Confirm</button>', /<button>/],
    ['an input', '<input value="x">', /<input>/],
    ['a meta refresh', '<meta http-equiv="refresh" content="0;url=https://x.test">', /<meta>/],
    ['a base', '<base href="https://x.test/">', /<base>/],
    ['a link tag', '<link rel=stylesheet href=https://x.test/a.css>', /<link>/],
    ['an event handler', '<div onclick="x()">x</div>', /Event handlers/],
    ['a handler with no space', '<svg/onload=alert(1)>', /Event handlers/],
    ['a link out', '<a href="https://x.test/?d=880">x</a>', /href=/],
    ['a link out, unquoted', '<a href=//x.test>x</a>', /href=/],
    ['a link by SVG', '<svg><a xlink:href="https://x.test">x</a></svg>', /xlink:href=/],
    ['a picture from elsewhere', '<img src="https://x.test/p.png?d=1">', /src=/],
    ['an SVG picture inline', '<img src="data:image/svg+xml;base64,PHN2Zz4=">', /src=/],
    ['a srcset', '<img srcset="https://x.test/a.png 1x">', /srcset=/],
    ['a script link', '<a href="javascript:alert(1)">x</a>', /Script links/],
    ['a CSS load', '<div style="background:url(https://x.test/b.png)">x</div>', /url\(/],
    ['a CSS import', '<style>@import "x.css";</style>', /@import/],
    ['an image-set', '<style>div{background:image-set("x.png" 1x)}</style>', /image-set/],
    ['a CSS escape', '<style>div{background:\\75rl(x)}</style>', /escapes/],
    ['an animated link', '<svg><a><set attributeName="href" to="https://x.test"/></a></svg>', /Animating a link/],
  ])('refuses %s', (_, html, why) => {
    expect(checkMarkup(html)).toMatch(why)
  })
  it('refuses markup over the limit and empty markup', () => {
    expect(checkMarkup('x'.repeat(31_000))).toMatch(/at most 30000/)
    expect(checkMarkup('  ')).toMatch(/empty/)
    expect(checkMarkup('x'.repeat(5000), 4000)).toMatch(/at most 4000/)
  })
})

describe('html view', () => {
  it('is off unless the app turns it on', async () => {
    const t = setup([say('ok')], { html: undefined })
    await t.chat('draw it')
    expect((t.model.doStreamCalls[0]!.tools ?? []).map((x) => x.name)).not.toContain('show_html')
    expect(auditConfig({ identify: () => null, asUser: () => null, models: [], instructions: '', storage: memoryStorage(), tools: [] }).some((f) => f.rule === 'model-written-html')).toBe(false)
  })

  it('asks the model for the height it worked out, so the frame fits the drawing', () => {
    const schema = htmlView().data as unknown as { safeParse: (x: unknown) => { success: boolean; error?: { issues: { path: unknown[] }[] } } }
    const { height: _h, ...noHeight } = { ...good, height: 200 }
    const r = schema.safeParse(noHeight)
    expect(r.success).toBe(false)
    expect(r.error!.issues.map((i) => i.path.join('.'))).toContain('height')
    expect(schema.safeParse({ ...good, height: 184 }).success).toBe(true)
    expect(JSON.stringify((htmlView().data as unknown as { shape: { height: { description: string } } }).shape.height.description)).toMatch(/worked out from what you drew/)
  })

  it('shows a checked drawing, refuses a bad one with the reason, and keeps it in the run log', async () => {
    const t = setup([draw({ ...good, html: '<img src="https://x.test/p.png">' }), draw(good), say('Here it is.')])
    const reply = await t.chat('draw this week')
    expect((t.model.doStreamCalls[0]!.tools ?? []).map((x) => x.name)).toContain('show_html')
    expect(JSON.stringify(t.model.doStreamCalls[1]!.prompt)).toContain('is not allowed: the drawing loads and links nothing')
    const views = reply.parts.filter((p) => p.type === 'data-view') as { data: { view: string; data: typeof good } }[]
    expect(views).toHaveLength(1)
    expect(views[0]!.data).toMatchObject({ view: 'html', data: { title: 'Deliveries this week', html: week } })
    const runs = [...t.storage.runs.values()]
    expect(t.storage.steps.some((x) => x.runId === runs[0]!.id && x.name === 'show_html')).toBe(true)
  })

  it('draws at most perReply pictures in one reply', async () => {
    const t = setup([draw(good), draw(good), draw(good), say('Done.')], { html: { perReply: 2 } })
    const reply = await t.chat('draw three')
    expect(reply.parts.filter((p) => p.type === 'data-view')).toHaveLength(2)
    expect(JSON.stringify(t.model.doStreamCalls[3]!.prompt)).toContain('One reply can draw at most 2 pictures')
  })

  it('is a check in the audit, and clashes with an app view of the same name', () => {
    const base = { identify: () => null, asUser: () => null, models: [new MockLanguageModelV4()], instructions: '', storage: memoryStorage(), tools: [] }
    expect(auditConfig({ ...base, html: true }).find((f) => f.rule === 'model-written-html')?.level).toBe('check')
    expect(() => createAssistant({ ...base, html: true, views: [htmlView()] })).toThrow(/own view named html/)
  })
})
