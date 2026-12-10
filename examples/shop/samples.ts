// The Settings screen's "Sample orders", and the shop's screens with what each one's buttons do (screens[].actions).
// The same switch exists on the screen and, linked by `tool`, in the chat: decision 0007 in docs/decisions.
//
// DEMO_ACTIONS picks how much the assistant is told, to try each case by hand:
//   off       the Settings screen has the buttons, the assistant has no tool and no list (an app before 0007)
//   unlinked  the list names "Add sample orders" with no tool: the model points to Settings; `coverage()` reports a gap
//   (unset)   linked to add_sample_orders: the chat adds them as a card
import { defineTool, type ScreenInfo } from '@teovo/server'
import { z } from 'zod'
import { daysAgo, type Item, type Shop } from './shop.js'

export type ActionsMode = 'off' | 'unlinked' | 'linked'
export const actionsMode = (v = process.env.DEMO_ACTIONS): ActionsMode => (v === 'off' || v === 'unlinked' ? v : 'linked')

/** Five made-up orders from walk-in customers, to try the app with; marked `sample` so they can be removed. */
export function addSamples(shop: Shop): number[] {
  if (!shop.customers.some((c) => c.id === 'sample')) shop.customers.push({ id: 'sample', name: 'Sample customer', phone: '90000 00000', type: 'Walk-in', since: daysAgo(0) })
  const price = (id: string) => shop.products.find((p) => p.id === id)!.price
  const it = (productId: string, qty: number): Item => ({ productId, qty, price: price(productId) })
  const baskets = [[it('croissant', 4)], [it('sourdough', 1), it('cookies', 2)], [it('brownie', 1)], [it('cinnamon', 6)], [it('multigrain', 2), it('croissant', 2)]]
  const first = Math.max(...shop.orders.map((o) => o.no)) + 1
  const nos = baskets.map((items, i) => {
    const total = items.reduce((a, x) => a + x.qty * x.price, 0)
    shop.orders.push({ no: first + i, customerId: 'sample', date: daysAgo(i), status: i < 2 ? 'New' : 'Delivered', items, total, payments: [], sample: true })
    return first + i
  })
  return nos
}

/** Take sample orders out: the ones given, or every one. Returns how many went. */
export function removeSamples(shop: Shop, nos?: number[]): number {
  const before = shop.orders.length
  shop.orders = shop.orders.filter((o) => !(o.sample && (!nos || nos.includes(o.no))))
  if (!shop.orders.some((o) => o.customerId === 'sample')) shop.customers = shop.customers.filter((c) => c.id !== 'sample')
  return before - shop.orders.length
}

/** The chat's side of "Add sample orders": a card, applied on Confirm, with Undo. Owner only, like the screen. */
export const sampleOrdersTool = defineTool({
  name: 'add_sample_orders', kind: 'propose', roles: ['owner'], label: 'Prepared sample orders',
  description: 'Prepare adding 5 made-up sample orders (dummy data) to try the app with, as on Settings → Sample orders. They can be removed later on Settings.',
  input: z.object({}),
  run: () => ({ kind: 'add_sample_orders', title: 'Add 5 sample orders', after: { orders: 5 }, payload: {} }),
})

/** Its applier: `apply` adds them; Undo takes out exactly those. */
export const sampleOrdersCard = {
  roles: ['owner'],
  describe: () => ({ title: 'Add 5 sample orders', after: { orders: 5 }, lines: ['5 orders from "Sample customer", marked as samples', 'Remove them any time on Settings'] }),
  apply: (_p: unknown, ctx: { db: { shop: Shop } }) => ({ undo: addSamples(ctx.db.shop), note: 'Added 5 sample orders', link: { label: 'Open orders', to: '/orders' } }),
  undo: (nos: unknown, _p: unknown, ctx: { db: { shop: Shop } }) => { removeSamples(ctx.db.shop, nos as number[]) },
}

/** The shop's screens, and what each one's buttons do. */
export function shopScreens(mode: ActionsMode = 'linked'): ScreenInfo[] {
  const list = mode !== 'off'
  return [
    { path: '/dashboard', title: 'Dashboard', description: 'sales, money to collect, today\'s orders and low stock at a glance', ...(list ? { actions: [] } : {}) },
    { path: '/orders', title: 'Orders', description: 'all orders, their status and what is due', filters: { unpaid: "'yes' to show only orders with money due", status: 'New, Baking, Ready or Delivered' },
      ...(list ? { actions: [{ label: 'Mark several paid', tool: 'settle_orders' }] } : {}) },
    { path: '/orders/:no', title: 'Order', description: 'one order: items, payments, note',
      ...(list ? { actions: [{ label: 'Record payment', tool: 'record_payment' }, { label: 'Change status', tool: 'set_status' }, { label: 'Change total', tool: 'change_total' }, { label: 'Check UPI again', tool: 'recheck_upi' }] } : {}) },
    { path: '/customers', title: 'Customers', description: 'everyone who orders, with what they spent and owe', ...(list ? { actions: [] } : {}) },
    { path: '/customers/:id', title: 'Customer', description: 'one customer and their orders', ...(list ? { actions: [] } : {}) },
    { path: '/products', title: 'Products', description: 'prices and stock', filters: { low: "'yes' to show only products running low or out of stock" },
      ...(list ? { actions: [{ label: 'Restock', tool: 'restock' }] } : {}) },
    { path: '/expenses', title: 'Expenses', description: 'money spent, by category',
      // Quick add fills its form from a note, a recording or a bill photo; the chat has its own expense form.
      ...(list ? { actions: [{ label: 'Quick add', onScreen: true as const, controls: ['Fill', 'Say it', 'Scan bill', 'Save'] }] } : {}) },
    { path: '/settings', title: 'Settings', description: 'the shop\'s settings and the owner\'s account', roles: ['owner'],
      ...(list ? { actions: [
        { label: 'Add sample orders', ...(mode === 'linked' ? { tool: 'add_sample_orders' } : {}) },
        // Bulk removal stays on the screen, behind its own "are you sure?".
        { label: 'Remove sample orders', onScreen: true as const },
        { label: 'Change password', onScreen: true as const },
      ] } : {}) },
  ]
}
