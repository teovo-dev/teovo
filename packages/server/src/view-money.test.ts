import { describe, expect, it } from 'vitest'
import { chartView, recordView, tableView, tilesView } from './views'

// A memory like "always show money in lakhs" once made a model write ₹3,150 as 0.0315 in a money column, which the
// panel then showed as ₹0.03. Money has at most 2 decimals, so such a value is refused and the model is told why.
describe('money in views is the tools’ own numbers', () => {
  it('refuses money divided into lakhs, in every view that shows money', () => {
    expect(tableView.data.safeParse({ columns: [{ key: 'due', label: 'Due', format: 'money' }], rows: [{ due: 0.0315 }] }).success).toBe(false)
    expect(recordView.data.safeParse({ title: 'Order', fields: [{ label: 'Total', value: 0.0088, format: 'money' }] }).success).toBe(false)
    expect(chartView.data.safeParse({ type: 'bar', x: { key: 'd' }, series: [{ key: 's', label: 'Sales', format: 'money' }], rows: [{ d: 'Mon', s: 0.42 }, { d: 'Tue', s: 0.4281 }] }).success).toBe(false)
    expect(tilesView.data.safeParse({ tiles: [{ label: 'To collect', value: 0.0928, format: 'money' }] }).success).toBe(false)
    const r = tableView.data.safeParse({ columns: [{ key: 'due', label: 'Due', format: 'money' }], rows: [{ due: 0.0315 }] })
    expect(r.error!.issues[0]!.message).toContain('exactly as the tools returned it')
  })

  it('takes whole amounts, paise, other number columns and empty cells as they are', () => {
    expect(tableView.data.safeParse({ columns: [{ key: 'due', label: 'Due', format: 'money' }, { key: 'kg', label: 'Kg', format: 'number' }], rows: [{ due: 3150, kg: 0.125 }, { due: 99.5, kg: 1 }, { due: null, kg: 2 }, { due: 12.35, kg: 3 }] }).success).toBe(true)
    expect(tilesView.data.safeParse({ tiles: [{ label: 'Sales', value: 42820.4, format: 'money' }, { label: 'Up', value: 12.345, format: 'percent' }] }).success).toBe(true)
  })

  it('tells the model not to divide numbers, even when the person asked for lakhs', () => {
    for (const v of [tableView, recordView, chartView, tilesView]) expect(v.description).toContain('never divide them into lakhs')
  })
})
