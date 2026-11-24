import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { startRuntime } from './helpers/storefront-runtime.mjs'
import { paymentProofPng } from './helpers/payment-fixtures.mjs'
import { ownerClient, verifyBuyer, action } from './helpers/buyer-fixtures.mjs'

// Insert actual old-schema rows before 0010; migration is exercised, not mocked.
test('Commerce migration preserves old money, proofs and stock without fabricating buyer receipt', async t => {
  const ids = { customer: randomUUID(), product: randomUUID(), active: randomUUID(), cancelled: randomUUID(), completed: randomUUID() }
  const runtime = await startRuntime('development', { beforeCommerceMigration: async sql => {
    await sql`insert into customers(id,channel,identifier,name,contact) values(${ids.customer},'WEB','legacy-test','Legacy Buyer','legacy@shaf.test')`
    await sql`insert into products(id,name,category,price,specification,status,image_urls) values(${ids.product},'Historical Device','Smartphone',1000,'{}','ACTIVE','[]')`
    await sql`insert into inventory_transactions(product_id,type,movement,reference_type,quantity) values(${ids.product},'IN','IN','MANUAL',5)`
    await sql`insert into orders(id,customer_id,status,channel_origin,total_amount,payment_method,payment_status,payment_review,fulfillment,delivery_status,paid_at,shipped_at,delivered_at)
      values(${ids.active},${ids.customer},'CONFIRMED','WEB',1000,'QRIS','PAID','VERIFIED',${sql.json({ method: 'DELIVERY', recipient: 'Legacy Buyer', phone: '081234567890', address: 'Bandung' })},'DELIVERED',now()-interval '2 days',now()-interval '1 day',now()-interval '1 hour')`
    await sql`insert into orders(id,customer_id,status,channel_origin,total_amount,payment_method,payment_status,paid_at,cancelled_at) values(${ids.cancelled},${ids.customer},'CANCELLED','WEB',1000,'CASH','PAID',now()-interval '2 days',now()-interval '1 day')`
    await sql`insert into orders(id,customer_id,status,channel_origin,total_amount,payment_method,payment_status,paid_at,completed_at,fulfillment) values(${ids.completed},${ids.customer},'COMPLETED','WEB',1000,'CASH','PAID',now()-interval '2 days',now()-interval '1 day',${sql.json({ method: 'PICKUP' })})`
    for (const id of [ids.active, ids.completed]) {
      await sql`insert into order_items(order_id,product_id,quantity,price_at_order,line_total) values(${id},${ids.product},1,1000,1000)`
      await sql`insert into inventory_transactions(product_id,type,movement,reference_type,quantity,reference_id) values(${ids.product},'OUT','OUT','ORDER',1,${id})`
    }
    await sql`insert into order_payment_proofs(order_id,mime,size,data) values(${ids.active},'image/png',${paymentProofPng.length},${paymentProofPng})`
  } })
  t.after(runtime.stop)
  const { sql } = runtime
  const owner = await ownerClient(runtime)
  const migrated = (await sql`select * from orders where id=${ids.active}`)[0]
  assert.equal(migrated.status, 'REVIEW')
  assert.equal(migrated.payment_status, 'PAID')
  assert.equal(Number(migrated.total_amount), 1000)
  assert.equal(migrated.fulfillment_status, 'DELIVERED')
  assert.equal(migrated.confirmation_source, 'HISTORICAL_ADMIN')
  assert.equal(migrated.received_at, null)
  assert.equal(migrated.buyer_id, null)
  assert.equal(migrated.buyer_email, null)
  const proof = (await sql`select data,review_status,revision from order_payment_proofs where order_id=${ids.active}`)[0]
  assert.deepEqual(Buffer.from(proof.data), paymentProofPng)
  assert.equal(proof.review_status, 'VERIFIED')
  assert.equal(proof.revision, 1)
  assert.equal(Number((await sql`select current_stock from v_product_stock where product_id=${ids.product}`)[0].current_stock), 3)
  assert.equal((await sql`select id from inventory_transactions where product_id=${ids.product}`).length, 3)
  const oldCancelled = (await sql`select status,payment_status,refund_status from orders where id=${ids.cancelled}`)[0]
  assert.deepEqual(oldCancelled, { status: 'CANCELLED', payment_status: 'PAID', refund_status: 'RECONCILE' })
  assert.equal((await sql`select status from orders where id=${ids.completed}`)[0].status, 'COMPLETED')
  const verified = await verifyBuyer(runtime, 'legacy@shaf.test')
  const unlinked = await verified.client.request('GET', `/buyer/orders/${ids.active}`)
  assert.equal(unlinked.status, 404, unlinked.text)
  const reconstructed = await action(owner, ids.active, 'reconcile', {
    buyer_email: 'legacy@shaf.test', identity_source: 'PHONE', identity_note: 'Pemeriksaan identitas langsung oleh toko', payment_method: 'QRIS',
    fulfillment: { method: 'DELIVERY', recipient: 'Legacy Buyer', phone: '081234567890', address: 'Bandung' },
    shipping_fee: 0, courier: 'Kurir historis', fulfillment_window: 'Sudah dikirim pada transaksi lama', pickup_deadline: null,
    confirmation_source: 'PHONE', confirmation_note: 'Pembeli menyetujui rincian transaksi lama', decision: 'ACCEPTED'
  })
  assert.equal(reconstructed.status, 'ACCEPTED')
  assert.equal(reconstructed.total_amount, 1000)
  assert.equal(reconstructed.received_at, null)
  const linked = await verified.client.request('GET', `/buyer/orders/${ids.active}`)
  assert.equal(linked.status, 200, linked.text)
  const received = await verified.client.request('POST', `/buyer/orders/${ids.active}/receive`, { all_received: true })
  assert.equal(received.status, 200, received.text)
  assert.equal(received.data.status, 'COMPLETED')
  assert.equal(Number((await sql`select current_stock from v_product_stock where product_id=${ids.product}`)[0].current_stock), 3)
})
