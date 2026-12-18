// @vitest-environment happy-dom
// Share and download: the CSV, the blocks a picture and a printed page are made of, and the buttons in the panel.
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { builtinViews, createAssistant, memoryStorage } from '@teovo/server'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MockLanguageModelV4 } from 'ai/test'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssistantPanel, AssistantProvider, elementPicture, fileName, fillPrintDoc, paintBlocks, printBlocks, replyBlocks, shareFile, sheetCsv, textBlocks, viewBlocks, viewSheet, type Block, type TeovoMessage } from './index'

const inr = { locale: 'en-IN', currency: 'INR', timeZone: 'Asia/Kolkata' }
const unpaid = { title: 'Unpaid', columns: [{ key: 'name', label: 'Customer' }, { key: 'due', label: 'Due', format: 'money' as const }, { key: 'on', label: 'Since', format: 'date' as const }],
  rows: [{ name: 'Asha', due: 900, on: '2026-11-27' }, { name: 'Bina, Chand "B"', due: -50.5, on: null }] }

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = '' })

describe('a view as CSV', () => {
  it('writes the tools\' own values, quoted where a comma or quote needs it', () => {
    expect(sheetCsv(viewSheet({ view: 'table', data: unpaid })!)).toBe('Customer,Due,Since\r\nAsha,900,2026-11-27\r\n"Bina, Chand ""B""",-50.5,')
  })

  it('never lets a cell run as a formula in a spreadsheet', () => {
    const data = { columns: [{ key: 'note', label: '=Note' }, { key: 'n', label: 'N' }], rows: [{ note: '=HYPERLINK("http://evil.test","Pay")', n: -3 }, { note: '+1', n: 2 }, { note: '@SUM(A1)', n: 1 }, { note: '-2+3', n: 0 }, { note: '\t=1', n: 0 }] }
    const lines = sheetCsv(viewSheet({ view: 'table', data })!).split('\r\n')
    expect(lines[0]).toBe("'=Note,N")
    expect(lines[1]).toBe('"\'=HYPERLINK(""http://evil.test"",""Pay"")",-3')   // a real negative number stays a number
    expect(lines.slice(2).map((l) => l[0])).toEqual(["'", "'", "'", "'"])
  })

  it('gives a chart its x column and one column per series', () => {
    const chart = { title: 'Sales', type: 'bar', x: { key: 'day', label: 'Day', format: 'date' }, series: [{ key: 'sales', label: 'Sales', format: 'money' }], rows: [{ day: '2026-11-26', sales: 1200 }, { day: '2026-11-27', sales: 800 }] }
    expect(sheetCsv(viewSheet({ view: 'chart', data: chart })!)).toBe('Day,Sales\r\n2026-11-26,1200\r\n2026-11-27,800')
  })

  it('has nothing for views without rows, or data of another shape', () => {
    expect(viewSheet({ view: 'record', data: { title: 'Order', fields: [] } })).toBeNull()
    expect(viewSheet({ view: 'table', data: { rows: 'all of them' } })).toBeNull()
    expect(viewSheet({ view: 'table', data: null })).toBeNull()
  })

  it('names the file from the title, in any script, without path marks', () => {
    expect(fileName('Unpaid: Nov/Dec <2026>', 'csv')).toBe('Unpaid NovDec 2026.csv')
    expect(fileName('बकाया ऑर्डर', 'csv')).toBe('बकाया ऑर्डर.csv')
    expect(fileName('../../etc', 'csv')).toBe('etc.csv')
    expect(fileName(undefined, 'pdf', 'chart')).toBe('chart.pdf')
  })
})

describe('a reply as blocks', () => {
  it('writes a table the way the tenant writes money and dates, numbers to the right', () => {
    const [t] = viewBlocks({ view: 'table', data: unpaid }, inr)
    expect(t).toEqual({ type: 'table', title: 'Unpaid', head: ['Customer', 'Due', 'Since'], right: [false, true, false], rows: [['Asha', '₹900.00', '27 Nov 2026'], ['Bina, Chand "B"', '-₹50.50', '—']], more: 0 })
  })

  it('keeps a picture short and a page whole', () => {
    const data = { columns: [{ key: 'n', label: 'N' }], rows: Array.from({ length: 45 }, (_, n) => ({ n })) }
    const short = viewBlocks({ view: 'table', data }, undefined)[0] as Extract<Block, { type: 'table' }>
    expect([short.rows.length, short.more]).toEqual([30, 15])
    const whole = viewBlocks({ view: 'table', data }, undefined, true)[0] as Extract<Block, { type: 'table' }>
    expect([whole.rows.length, whole.more]).toEqual([45, 0])
  })

  it('draws a record, tiles and a chart; a page gets the chart\'s numbers too; nothing for choices or a form', () => {
    expect(viewBlocks({ view: 'record', data: { title: 'Order 142', fields: [{ label: 'Total', value: 1250, format: 'money' }, { label: 'Paid', value: null }] } }, inr))
      .toEqual([{ type: 'pairs', title: 'Order 142', pairs: [['Total', '₹1,250.00'], ['Paid', '—']] }])
    expect(viewBlocks({ view: 'tiles', data: { tiles: [{ label: 'Sales', value: 5000, format: 'money', change: 12.5, note: 'vs last week' }, { label: 'Margin', value: 31.25, format: 'percent' }] } }, inr))
      .toEqual([{ type: 'tiles', title: undefined, tiles: [{ label: 'Sales', value: '₹5,000.00', change: '▲ 12.5% vs last week', dir: 'up' }, { label: 'Margin', value: '31.3%' }] }])
    const chart = { title: 'Sales', type: 'line', x: { key: 'day' }, series: [{ key: 'sales', label: 'Sales' }], rows: [{ day: 'Mon', sales: 3 }] }
    expect(viewBlocks({ view: 'chart', data: chart }, inr).map((b) => b.type)).toEqual(['chart'])
    expect(viewBlocks({ view: 'chart', data: chart }, inr, true).map((b) => b.type)).toEqual(['chart', 'table'])
    expect(viewBlocks({ view: 'choices', data: { question: 'Which?', options: [{ label: 'A' }] } }, inr)).toEqual([])
    expect(viewBlocks({ view: 'form', data: { title: 'New', fields: [], submit: {} } }, inr)).toEqual([])
    expect(viewBlocks({ view: 'my_own', data: { rows: [{ a: 1 }], columns: [{ key: 'a', label: 'A' }] } }, inr)).toEqual([])
  })

  it('reads Markdown as headings, paragraphs, list items and tables, in plain words', () => {
    const md = '## This week\n\nSales were **up** on [Friday](/days/5).\n\n- Croissants: `120`\n- *Kulfi*: 40\n\n| Product | Sold |\n|---|---:|\n| Croissant | 120 |\n| Kulfi \\| small | 40 |\n\n```\nraw_text here\n```'
    expect(textBlocks(md)).toEqual([
      { type: 'text', text: 'This week', style: 'h' }, { type: 'gap' },
      { type: 'text', text: 'Sales were up on Friday.', style: 'p' }, { type: 'gap' },
      { type: 'text', text: 'Croissants: 120', style: 'li' }, { type: 'text', text: 'Kulfi: 40', style: 'li' }, { type: 'gap' },
      { type: 'table', head: ['Product', 'Sold'], right: [false, true], rows: [['Croissant', '120'], ['Kulfi | small', '40']], more: 0 }, { type: 'gap' },
      { type: 'text', text: 'raw_text here', style: 'p' },
    ])
  })

  it('puts a reply\'s words and views in the order shown, and leaves out cards and steps', () => {
    const message = { metadata: { formats: inr }, parts: [
      { type: 'data-step', data: { name: 'list_orders', state: 'done' } },
      { type: 'data-view', id: 'v1', data: { view: 'table', data: unpaid } },
      { type: 'data-card', data: { id: 'c1', title: 'Mark paid' } },
      { type: 'text', text: 'Two are unpaid.' },
    ] } as unknown as TeovoMessage
    expect(replyBlocks(message).map((b) => b.type)).toEqual(['table', 'gap', 'text'])
  })
})

/** A canvas context that keeps what was written: every character is 7 wide. */
function fakeCtx() {
  const texts: { s: string; x: number; y: number; align: string }[] = []
  const rects: number[][] = []
  const ctx = {
    font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, lineJoin: 'miter', textAlign: 'left', textBaseline: 'alphabetic',
    measureText: (s: string) => ({ width: Array.from(s).length * 7 }),
    fillText(s: string, x: number, y: number) { texts.push({ s, x, y, align: this.textAlign }) },
    fillRect: (...a: number[]) => { rects.push(a) },
    beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, arc() {}, fill() {}, scale() {},
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, texts, rects }
}

describe('the picture', () => {
  const blocks: Block[] = [
    { type: 'text', text: 'Two orders are unpaid.', style: 'p' }, { type: 'gap' },
    ...viewBlocks({ view: 'table', data: unpaid }, inr),
    ...viewBlocks({ view: 'tiles', data: { title: 'Today', tiles: [{ label: 'Sales', value: 5000, format: 'money', change: -2 }] } }, inr),
    ...viewBlocks({ view: 'chart', data: { title: 'Week', type: 'bar', x: { key: 'day' }, series: [{ key: 'a', label: 'Sales' }, { key: 'b', label: 'Costs' }], rows: [{ day: 'Mon', a: 3, b: 1 }, { day: 'Tue', a: 5, b: 2 }] } }, inr),
  ]

  it('measures without drawing, and draws to the same height', () => {
    const dry = fakeCtx()
    const h = paintBlocks(dry.ctx, blocks, { name: 'Teovo', date: '4 Dec 2026', dry: true })
    expect(dry.texts).toEqual([])
    expect(dry.rects).toEqual([])
    const real = fakeCtx()
    expect(paintBlocks(real.ctx, blocks, { name: 'Teovo', date: '4 Dec 2026' })).toBe(h)
    const said = real.texts.map((t) => t.s)
    for (const s of ['Teovo', '4 Dec 2026', 'Two orders are unpaid.', 'Unpaid', 'Customer', '₹900.00', '27 Nov 2026', 'Today', '₹5,000.00', '▼ 2%', 'Week', 'Mon', 'Costs']) expect(said).toContain(s)
    expect(real.texts.find((t) => t.s === '₹900.00')!.align).toBe('right')
    expect(real.texts.every((t) => t.x >= 0 && t.x <= 720 && t.y <= h)).toBe(true)
  })

  it('wraps long lines, breaks a word that is wider than the picture, and cuts a long cell with …', () => {
    const long: Block[] = [
      { type: 'text', text: Array.from({ length: 40 }, () => 'croissant').join(' '), style: 'p' },
      { type: 'text', text: 'x'.repeat(250), style: 'p' },
      { type: 'pairs', title: 'Order', pairs: [['Note', 'n'.repeat(200)]] },
    ]
    const { ctx, texts } = fakeCtx()
    paintBlocks(ctx, long)
    expect(texts.every((t) => Array.from(t.s).length * 7 <= 720 - 56)).toBe(true)
    expect(texts.filter((t) => t.s.startsWith('croissant')).length).toBeGreaterThan(3)
    expect(texts.filter((t) => /^x+$/.test(t.s)).map((t) => t.s).join('')).toBe('x'.repeat(250))
    expect(texts.find((t) => t.s.startsWith('nnn'))!.s.endsWith('…')).toBe(true)
  })

  it('cuts only the widest column of a table that is too wide', () => {
    const data = { columns: [{ key: 'name', label: 'Customer' }, { key: 'kind', label: 'Type' }, { key: 'due', label: 'Due', format: 'money' }], rows: [{ name: 'Hotel Lakeview '.repeat(12), kind: 'Business', due: 180000 }] }
    const { ctx, texts } = fakeCtx()
    paintBlocks(ctx, viewBlocks({ view: 'table', data }, inr))
    const said = texts.map((t) => t.s)
    expect(said).toContain('Business')
    expect(said).toContain('₹1,80,000.00')
    expect(said.find((s) => s.startsWith('Hotel'))!.endsWith('…')).toBe(true)
  })

  it('stops at the tallest picture a phone can draw', () => {
    const many: Block[] = Array.from({ length: 2000 }, () => ({ type: 'text' as const, text: 'line', style: 'p' as const }))
    expect(paintBlocks(fakeCtx().ctx, many, { dry: true })).toBeLessThanOrEqual(5600)
  })
})

describe('the printed page', () => {
  it('writes cells as text, never as HTML', () => {
    const doc = document.implementation.createHTMLDocument('')
    const data = { title: '<b>Notes</b>', columns: [{ key: 'note', label: 'Note' }, { key: 'n', label: 'N', format: 'number' }], rows: [{ note: '<img src=x onerror="alert(1)"><script>alert(2)</script>', n: 3 }] }
    fillPrintDoc(doc, [{ type: 'text', text: 'Hello', style: 'li' }, ...viewBlocks({ view: 'table', data }, inr, true), ...viewBlocks({ view: 'record', data: { title: 'Order', fields: [{ label: 'Total', value: 5 }] } }, inr, true)], { title: 'Notes', name: 'Teovo', date: '4 Dec 2026' })
    expect(doc.title).toBe('Notes')
    expect(doc.querySelector('img, script, b:not(.tile b)')).toBeNull()
    expect(doc.querySelector('h2')!.textContent).toBe('<b>Notes</b>')
    expect(doc.querySelector('tbody td')!.textContent).toBe('<img src=x onerror="alert(1)"><script>alert(2)</script>')
    expect(doc.querySelector('thead th.r')!.textContent).toBe('N')
    expect(doc.querySelector('.from')!.textContent).toBe('Teovo4 Dec 2026')
    expect(doc.querySelector('p.li')!.textContent).toBe('• Hello')
    expect(doc.querySelector('tbody th[scope=row]')!.textContent).toBe('Total')
  })

  it('prints from a hidden frame of its own and takes the last one away', () => {
    const print = vi.fn()
    const real = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const e = real(tag)
      if (tag === 'iframe') {
        const doc = document.implementation.createHTMLDocument('')
        Object.defineProperty(e, 'contentDocument', { value: doc })
        Object.defineProperty(e, 'contentWindow', { value: { print, focus() {}, addEventListener() {} } })
      }
      return e
    }) as typeof document.createElement)
    const blocks = viewBlocks({ view: 'table', data: unpaid }, inr, true)
    expect(printBlocks(blocks, { title: 'Unpaid' })).toBe(true)
    expect(printBlocks(blocks, { title: 'Unpaid' })).toBe(true)
    expect(print).toHaveBeenCalledTimes(2)
    const frames = document.querySelectorAll('iframe')
    expect(frames.length).toBe(1)
    expect(frames[0]!.contentDocument!.querySelectorAll('tbody tr').length).toBe(2)
    expect(frames[0]!.getAttribute('aria-hidden')).toBe('true')
  })
})

describe('sharing a file', () => {
  const blob = new Blob(['x'], { type: 'image/png' })
  const saved = () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }))
    return click
  }
  const phone = (share: (d: { files: File[] }) => Promise<void>, canShare = () => true) => {
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true })
    Object.defineProperty(navigator, 'canShare', { value: canShare, configurable: true })
    Object.defineProperty(navigator, 'share', { value: share, configurable: true })
  }
  afterEach(() => { for (const k of ['maxTouchPoints', 'canShare', 'share']) delete (navigator as unknown as Record<string, unknown>)[k] })

  it('saves it on a desktop', async () => {
    const click = saved()
    expect(await shareFile(blob, 'reply.png')).toBe('saved')
    expect(click).toHaveBeenCalledTimes(1)
  })

  it('hands it to the phone\'s share sheet, as a file and nothing else', async () => {
    const click = saved()
    const share = vi.fn(async (_: { files: File[] }) => {})
    phone(share)
    expect(await shareFile(blob, 'reply.png')).toBe('shared')
    const sent = share.mock.calls[0]![0]
    expect(Object.keys(sent)).toEqual(['files'])
    expect([sent.files[0]!.name, sent.files[0]!.type]).toEqual(['reply.png', 'image/png'])
    expect(click).not.toHaveBeenCalled()
  })

  it('does nothing more when the person closes the sheet, and saves when the phone refuses files', async () => {
    const click = saved()
    phone(async () => { throw Object.assign(new Error('closed'), { name: 'AbortError' }) })
    expect(await shareFile(blob, 'reply.png')).toBe('cancelled')
    expect(click).not.toHaveBeenCalled()
    phone(async () => {}, () => false)
    expect(await shareFile(blob, 'reply.png')).toBe('saved')
    expect(click).toHaveBeenCalledTimes(1)
  })
})

describe('in the panel', () => {
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
  const streamOf = (parts: unknown[]) => ({ stream: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p as LanguageModelV4StreamPart); c.close() } }) })
  const say = (text: string) => streamOf([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage }])
  const call = (toolName: string, input: unknown) => streamOf([{ type: 'tool-call', toolCallId: `c-${toolName}`, toolName, input: JSON.stringify(input) }, { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage }])
  function mount(steps: ReturnType<typeof say>[], panel: { share?: boolean } = {}) {
    const teovo = createAssistant({
      identify: () => ({ tenantId: 'shop-1', userId: 'u1', role: 'owner' }), asUser: () => null, tools: [], instructions: 'Help.', storage: memoryStorage(),
      models: [new MockLanguageModelV4({ doStream: steps as never })], views: builtinViews, name: 'Oven', formats: inr,
    })
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => teovo.fetch(new Request(new URL(String(input), 'https://app.test'), init))) as typeof globalThis.fetch
    render(<AssistantProvider endpoint="/api/assistant" fetch={fetch}><AssistantPanel {...panel} /></AssistantProvider>)
  }
  async function ask(text: string) {
    await userEvent.type(screen.getByLabelText('Message'), text)
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
  }
  const table = { title: 'Unpaid', columns: [{ key: 'name', label: 'Customer' }, { key: 'due', label: 'Due', format: 'money' }], rows: [{ name: 'Asha', due: 900 }, { name: '=cmd', due: 50 }] }

  it('downloads a table as a CSV file a spreadsheet opens, named after it', async () => {
    const made: Blob[] = []
    const names: string[] = []
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => { made.push(b); return 'blob:x' }, revokeObjectURL: () => {} }))
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download) })
    mount([call('show_table', table), say('Two are unpaid.')])
    await ask('unpaid?')
    await userEvent.click(within(await screen.findByRole('toolbar', { name: 'Unpaid' })).getByRole('button', { name: 'Download' }))
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['CSV, for a spreadsheet', 'Copy as a table', 'Picture (PNG)', 'Print or save as PDF'])
    await userEvent.click(screen.getByRole('menuitem', { name: 'CSV, for a spreadsheet' }))
    expect(names).toEqual(['Unpaid.csv'])
    expect(made[0]!.type).toBe('text/csv;charset=utf-8')
    expect(new Uint8Array(await made[0]!.arrayBuffer()).slice(0, 3)).toEqual(new Uint8Array([0xef, 0xbb, 0xbf]))   // so Excel reads ₹ and other scripts
    expect(await made[0]!.text()).toContain("Customer,Due\r\nAsha,900\r\n'=cmd,50")
    expect(screen.getByRole('button', { name: 'Save as a picture' })).toBeTruthy()
  })

  it('offers nothing to export or open on choices, and no Download at all with share off', async () => {
    mount([call('show_choices', { question: 'Which Riya?', options: [{ label: 'Riya Sharma' }, { label: 'Riya K' }] }), say('Pick one.')])
    await ask('riya?')
    await screen.findByRole('group', { name: 'Which Riya?' })
    await screen.findByText('Pick one.')
    expect(document.querySelector('.tv-frame')).toBeNull()
    cleanup()
    mount([call('show_table', table), say('Two are unpaid.')], { share: false })
    await ask('unpaid?')
    await screen.findByText('Asha')
    await screen.findByText('Two are unpaid.')
    expect(screen.queryByRole('button', { name: /^Download/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Full screen: Unpaid' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Save as a picture' })).toBeNull()
  })

  it('says so when the browser can\'t draw a picture', async () => {
    mount([say('Hello there.')])
    await ask('hi')
    await screen.findByText('Hello there.')
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    await userEvent.click(screen.getByRole('button', { name: 'Save as a picture' }))
    expect((await screen.findByRole('alert')).textContent).toBe('This browser can’t make a picture.')
  })

  it('copies the reply as the chat shows it into the picture, without its buttons, time or export links', async () => {
    document.body.innerHTML = `<div class="tv-message" style="width:300px"><div class="tv-text"><p>Total sales are <strong>$363</strong>.</p></div>
      <div class="tv-view"><div class="tv-view-export"><button>CSV</button></div></div>
      <div class="tv-msg-actions"><button aria-label="Copy">C</button><time class="tv-time">9:29 pm</time></div></div>`
    let markup = ''
    vi.spyOn(XMLSerializer.prototype, 'serializeToString').mockImplementation(function (n: Node) { markup = (n as Element).outerHTML; return markup })
    const draw = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ scale: () => {}, drawImage: draw } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb: BlobCallback) => cb(new Blob(['png'], { type: 'image/png' })))
    const loads = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!
    vi.spyOn(HTMLImageElement.prototype, 'src', 'set').mockImplementation(function (this: HTMLImageElement, v: string) { loads.set!.call(this, v); setTimeout(() => this.onload?.(new Event('load'))) })
    const blob = await elementPicture(document.querySelector<HTMLElement>('.tv-message')!, { name: 'Teovo', date: '13 Dec 2026' })
    expect(blob.type).toBe('image/png')
    expect(draw).toHaveBeenCalled()
    expect(markup).toContain('Total sales are <strong')
    expect(markup).toContain('Teovo')
    expect(markup).not.toContain('9:29 pm')
    expect(markup).not.toContain('CSV')
    expect(markup).not.toContain('aria-label="Copy"')
    // Never the page's own markup by reference: every element carries its look in a style of its own.
    expect(markup).toMatch(/<p style="[^"]+"/)
    document.body.innerHTML = ''
  })
})
