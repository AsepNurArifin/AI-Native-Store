import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { startRuntime } from './helpers/storefront-runtime.mjs'
import { guestClient } from './helpers/guest-client.mjs'
import { verifyBuyer, ownerClient, checkoutBody, place, agree, action } from './helpers/buyer-fixtures.mjs'

const period = { from_date: new Date(Date.now() - 86400000).toISOString(), to_date: new Date(Date.now() + 86400000).toISOString(), group_by: 'day' }

test('Unified channel checkout and independently accounted money', async t => {
  const runtime = await startRuntime()
  t.after(runtime.stop)
  const { sql, origin, productIds } = runtime
  const owner = await ownerClient(runtime)
  const buyer = (await verifyBuyer(runtime, 'channels@shaf.test')).client

  await t.test('summary preserves all items, possession cannot confirm an order through old chat API', async () => {
    const ref = randomUUID().replaceAll('-', ''), customer = randomUUID(), conversation = randomUUID()
    await sql`insert into customers(id,channel,identifier) values(${customer},'TELEGRAM','test-channel')`
    await sql`insert into conversations(id,customer_id,channel,outcome) values(${conversation},${customer},'TELEGRAM','OPEN')`
    const items = [{ product_id: productIds[0], quantity: 1 }, { product_id: productIds[1], quantity: 2 }]
    const lines = [{ ...items[0], name: 'iPhone 15 Pro 128GB', unit_price: 18999000, discount_per_unit: 1899900, unit_effective: 17099100, line_total: 17099100 }, { ...items[1], name: 'Samsung Galaxy S24 Ultra 256GB', unit_price: 21999000, discount_per_unit: 3299850, unit_effective: 18699150, line_total: 37398300 }]
    await sql`insert into order_summaries(summary_ref,conversation_id,channel,payload,expires_at) values(${ref},${conversation},'TELEGRAM',${sql.json({ summary_ref: ref, items: lines, total: 54497400 })},now()+interval '20 minutes')`
    const view = await guestClient(origin).request('GET', `/checkout/summary?ref=${ref}`)
    assert.equal(view.status, 200, view.text)
    assert.deepEqual(view.data.items, items)
    const direct = await buyer.request('POST', `/chat/${conversation}/confirm`, { order_summary_ref: ref })
    assert.equal(direct.status, 404, direct.text)
    const body = checkoutBody(productIds[0], 54497400)
    body.items = items
    body.summary_ref = ref
    const created = await place(buyer, body)
    const order = await buyer.request('GET', `/buyer/orders/${created.order_id}`)
    assert.equal(order.data.channel_origin, 'TELEGRAM')
    assert.equal(order.data.items.length, 2)
    assert.equal(order.data.items.find(i => i.product_id === productIds[1]).quantity, 2)
    const before = Number((await sql`select count(*)::int n from orders`)[0].n)
    const callback = await guestClient(origin).request('POST', '/webhooks/telegram', { update_id: 50, callback_query: { id: 'cb', from: { id: 123, first_name: 'Test' }, message: { chat: { id: 123 } }, data: `CONFIRM:${ref}` } }, { headers: { 'X-Telegram-Bot-Api-Secret-Token': runtime.telegramSecret } })
    assert.equal(callback.status, 200, callback.text)
    assert.equal(Number((await sql`select count(*)::int n from orders`)[0].n), before)
  })

  await t.test('received funds and refunded money remain visible after cancellation; liabilities are not sales', async () => {
    const id = productIds[3], order = await place(buyer, checkoutBody(id, 3499000))
    await agree(owner, buyer, order.order_id)
    await action(owner, order.order_id, 'pay', { received_amount: 3499000 })
    await action(owner, order.order_id, 'cancel', { reason: 'Refund requested' })
    const beforeRefund = await owner.request('GET', '/analytics/sales?from_date=' + encodeURIComponent(period.from_date) + '&to_date=' + encodeURIComponent(period.to_date) + '&group_by=day')
    assert.equal(beforeRefund.status, 200, beforeRefund.text)
    assert.equal(beforeRefund.data.totals.product_sales, 0)
    assert.equal(beforeRefund.data.totals.received_funds, 3499000)
    assert.equal(beforeRefund.data.totals.pending_refund_liability, 3499000)
    await action(owner, order.order_id, 'refund', { step: 'COMPLETE', amount: 3499000, method: 'BANK', reference: 'FINANCE-REFUND-1', reason: 'Dana sudah dikembalikan' })
    const after = await owner.request('GET', '/analytics/sales?from_date=' + encodeURIComponent(period.from_date) + '&to_date=' + encodeURIComponent(period.to_date) + '&group_by=day')
    assert.equal(after.status, 200, after.text)
    assert.equal(after.data.totals.product_sales, 0)
    assert.equal(after.data.totals.received_funds, 3499000)
    assert.equal(after.data.totals.refunded_amount, 3499000)
    assert.equal(after.data.totals.pending_refund_liability, 0)
    await sql`update orders set paid_at=null,refunded_at=null where id=${order.order_id}`
    const undated = await owner.request('GET', '/analytics/sales?from_date=' + encodeURIComponent(period.from_date) + '&to_date=' + encodeURIComponent(period.to_date) + '&group_by=day')
    assert.equal(undated.data.totals.received_funds, 0)
    assert.equal(undated.data.totals.refunded_amount, 0)
    assert.equal(undated.data.totals.unallocated_received_funds, 3499000)
    assert.equal(undated.data.totals.unallocated_refunded_amount, 3499000)
    assert.equal(undated.data.totals.reconciliation_orders, 1)
  })
})
