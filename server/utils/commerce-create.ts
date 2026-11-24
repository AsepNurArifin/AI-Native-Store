import { createHash } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { buyers, customers, idempotencyKeys, inventoryTransactions, orderItems, orders, products } from '../database/schema'
import { quoteLine, round2 } from '../../shared/utils/pricing'
import type { DbLike } from './db'
import { activePromosFor, expireStaleOrders, invalidateStockCache, stocksFor } from './business'
import { OrderError, isUuid } from './errors'
import { commerceEvent, sendOrderNotifications } from './commerce-events'
import type { CommerceActor } from '../../shared/commerce'
import { getSummary } from './summary'

export interface CreateBuyerOrderInput {
  buyer: { id: string, email: string }
  name: string
  phone: string
  contact: string | null
  items: Array<{ product_id: string, quantity: number }>
  paymentMethod: 'CASH' | 'QRIS'
  fulfillment: Record<string, unknown>
  expectedTotal: number
  idempotencyKey: string
  summaryRef?: string | null
}
const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, val]) => [k, canonical(val)])) : v

export async function createBuyerOrder(db: DbLike, input: CreateBuyerOrderInput) {
  if (!isUuid(input.buyer.id) || !input.items.length || input.items.length > 50 || input.items.some(i => !isUuid(i.product_id) || !Number.isSafeInteger(i.quantity) || i.quantity <= 0) || new Set(input.items.map(i => i.product_id)).size !== input.items.length) throw new OrderError('VALIDATION', 'Item pesanan tidak valid atau produk duplikat.')
  if (!input.idempotencyKey || input.idempotencyKey.length > 64 || !Number.isFinite(input.expectedTotal) || input.expectedTotal < 0) throw new OrderError('VALIDATION', 'Total dan idempotency key wajib valid.')
  const items = [...input.items].sort((a, b) => a.product_id.localeCompare(b.product_id))
  const requestHash = createHash('sha256').update(JSON.stringify(canonical({ ...input, items, idempotencyKey: undefined }))).digest('hex')
  const key = `buyer:${createHash('sha256').update(`${input.buyer.id}:${input.idempotencyKey}`).digest('hex').slice(0, 58)}`
  await expireStaleOrders(db)
  const result = await db.transaction(async tx => {
    const [verified] = await tx.select().from(buyers).where(and(eq(buyers.id, input.buyer.id), eq(buyers.email, input.buyer.email))).limit(1)
    if (!verified?.verifiedAt) throw new OrderError('INVALID_STATE', 'Email pembeli harus diverifikasi sebelum membuat pesanan.')
    const claimed = await tx.insert(idempotencyKeys).values({ key, requestHash }).onConflictDoNothing().returning()
    if (!claimed.length) {
      const [existingKey] = await tx.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, key)).limit(1)
      if (existingKey?.requestHash !== requestHash) throw new OrderError('IDEMPOTENCY_CONFLICT', 'Permintaan dengan key yang sama mempunyai isi berbeda.')
      const [existing] = existingKey.orderId ? await tx.select().from(orders).where(eq(orders.id, existingKey.orderId)).limit(1) : []
      if (!existing || existing.buyerId !== input.buyer.id) throw new OrderError('IN_PROGRESS', 'Pesanan sedang diproses; ulangi dengan key yang sama.')
      return { order: existing, replayed: true }
    }
    let channel = 'WEB'
    let conversationId: string | null = null
    if (input.summaryRef) {
      const summary = await getSummary(tx, input.summaryRef)
      const summaryItems = summary?.items.map(i => ({ product_id: i.product_id, quantity: i.quantity })).sort((a, b) => a.product_id.localeCompare(b.product_id))
      if (!summary || JSON.stringify(summaryItems) !== JSON.stringify(items)) throw new OrderError('INVALID_STATE', 'Ringkasan telah kedaluwarsa atau item berbeda; buat ringkasan baru.')
      channel = summary.channel || 'WEB'
      conversationId = summary.conversation_id || null
    }
    if (input.fulfillment.method !== 'PICKUP' && input.fulfillment.method !== 'DELIVERY') throw new OrderError('VALIDATION', 'Metode penerimaan tidak valid.')
    if ((input.paymentMethod !== 'CASH' && input.paymentMethod !== 'QRIS') || (input.fulfillment.method === 'DELIVERY' && input.paymentMethod !== 'QRIS')) throw new OrderError('INVALID_PAYMENT_METHOD', 'Delivery wajib QRIS; pickup menerima Cash atau QRIS.')
    await tx.execute(sql`SELECT id FROM products WHERE id IN (${sql.join(items.map(i => sql`${i.product_id}::uuid`), sql`, `)}) ORDER BY id FOR UPDATE`)
    const ids = items.map(i => i.product_id)
    const [productRows, stock, promos] = await Promise.all([tx.select().from(products).where(inArray(products.id, ids)), stocksFor(tx, ids), activePromosFor(tx, ids)])
    const productMap = new Map(productRows.map(p => [p.id, p]))
    const lines = items.map(i => {
      const p = productMap.get(i.product_id)
      if (!p) throw new OrderError('PRODUCT_NOT_FOUND', 'Produk tidak ditemukan.')
      if (p.status !== 'ACTIVE') throw new OrderError('PRODUCT_INACTIVE', `${p.name} tidak aktif.`)
      const available = stock.get(p.id) ?? 0
      if (available < i.quantity) throw new OrderError('INSUFFICIENT_STOCK', `Stok ${p.name} hanya ${available}.`, { product_id: p.id, available })
      const promo = promos.get(p.id)
      return { p, quantity: i.quantity, promo, quote: quoteLine(Number(p.price), promo ? Number(promo.discountPercentage) : 0, i.quantity) }
    })
    const total = round2(lines.reduce((sum, line) => sum + line.quote.line_total, 0))
    if (input.expectedTotal !== total) throw new OrderError('PRICE_CHANGED', 'Harga berubah. Tinjau harga terbaru sebelum membuat pesanan; belum ada pembayaran.', { expected_total: input.expectedTotal, current_total: total, items: lines.map(l => ({ product_id: l.p.id, name: l.p.name, quantity: l.quantity, price_at_order: l.quote.unit_effective, line_total: l.quote.line_total })) })
    await tx.insert(customers).values({ channel: 'WEB', identifier: input.buyer.id, name: input.name, contact: input.contact }).onConflictDoNothing()
    const [customer] = await tx.select().from(customers).where(and(eq(customers.channel, 'WEB'), eq(customers.identifier, input.buyer.id))).limit(1)
    if (!customer) throw new OrderError('NOT_FOUND', 'Identitas pelanggan tidak ditemukan.')
    const expires = new Date(Date.now() + Number(useRuntimeConfig().orderTtlMinutes ?? 120) * 60_000)
    const [order] = await tx.insert(orders).values({ customerId: customer.id, buyerId: input.buyer.id, buyerEmail: input.buyer.email, buyerName: input.name, buyerPhone: input.phone, buyerContact: input.contact, status: 'REQUESTED', paymentStatus: 'UNPAID', paymentMethod: input.paymentMethod, fulfillment: input.fulfillment, channelOrigin: channel, conversationId, totalAmount: String(total), productAmount: String(total), shippingFee: '0', reservationExpiresAt: expires, expiresAt: expires, promotionSnapshot: Object.fromEntries(lines.filter(l => l.promo).map(l => [l.p.id, { promotion_id: l.promo!.id, discount_percentage: Number(l.promo!.discountPercentage), price_before: l.quote.unit_price, discount_per_unit: l.quote.discount_per_unit }])) }).returning()
    if (!order) throw new OrderError('NOT_FOUND', 'Pesanan gagal tercatat.')
    for (const line of lines) {
      await tx.insert(orderItems).values({ orderId: order.id, productId: line.p.id, productName: line.p.name, productSnapshot: { name: line.p.name, category: line.p.category, specification: line.p.specification, image_urls: line.p.imageUrls }, snapshotSource: 'ORIGINAL', quantity: line.quantity, priceAtOrder: String(line.quote.unit_effective), lineTotal: String(line.quote.line_total) })
      await tx.insert(inventoryTransactions).values({ productId: line.p.id, type: 'OUT', movement: 'OUT', referenceType: 'ORDER', quantity: line.quantity, referenceId: order.id })
    }
    await tx.update(idempotencyKeys).set({ orderId: order.id }).where(eq(idempotencyKeys.key, key))
    const actor: CommerceActor = { kind: 'BUYER', id: input.buyer.id }
    await commerceEvent(tx, order.id, actor, 'ORDER_CREATED', 'Pesanan tercatat; menunggu penawaran pemenuhan toko.', { product_amount: total })
    return { order, replayed: false }
  })
  if (!result.replayed) invalidateStockCache()
  await sendOrderNotifications(db, [result.order.id])
  return result
}
