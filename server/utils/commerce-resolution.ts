import { createHash } from 'node:crypto'
import { and, desc, eq, sql } from 'drizzle-orm'
import { buyers, inventoryTransactions, orderEvents, orderItems, orderOffers, orders } from '../database/schema'
import type { CommerceActor } from '../../shared/commerce'
import type { DbLike } from './db'
import { commerceEvent } from './commerce-events'
import { commerceFulfillment, commerceMoney, commercePhone, commerceRecord, commerceText, commerceUuid } from './commerce-input'
import { handoverStarted, latestProof, requireState, settled, type OrderRow } from './commerce-state'
import { isValidEmail, normalizeEmail } from './auth'
import { offerPayload } from './commerce-actions'
import { OrderError } from './errors'

export async function resolveOrder(tx: DbLike, o: OrderRow, actor: CommerceActor, action: string, body: Record<string, unknown>) {
  const now = new Date()
  if (action === 'reconcile') {
    requireState(o.legacyReview || o.status === 'REVIEW' || o.refundStatus === 'RECONCILE', 'Hanya pesanan historis yang memerlukan rekonsiliasi.')
    const reconciliationKey = createHash('sha256').update(JSON.stringify(body)).digest('hex')
    const [previous] = await tx.select({ detail: orderEvents.detail }).from(orderEvents).where(and(eq(orderEvents.orderId, o.id), eq(orderEvents.type, 'ORDER_RECONCILED'))).orderBy(desc(orderEvents.createdAt)).limit(1)
    if (previous?.detail.reconciliation_key === reconciliationKey) return
    const email = normalizeEmail(commerceText(body.buyer_email, 'Email pembeli', 255))
    if (!isValidEmail(email)) throw new OrderError('VALIDATION', 'Email pembeli tidak valid.')
    const identitySource = commerceText(body.identity_source, 'Sumber pemeriksaan identitas', 200)
    const identityNote = commerceText(body.identity_note, 'Catatan pemeriksaan identitas', 2000)
    const [buyer] = await tx.select({ id: buyers.id }).from(buyers).where(eq(buyers.email, email)).limit(1)
    const update: Partial<typeof orders.$inferInsert> = { buyerId: buyer?.id ?? null, buyerEmail: email }
    const terminal = ['CANCELLED', 'COMPLETED', 'RETURNED'].includes(o.status)
    if (o.refundStatus === 'RECONCILE') {
      requireState(body.refund_resolution === 'REQUIRED' || body.refund_resolution === 'COMPLETED', 'Dana historis yang diterima harus dinyatakan perlu refund atau sudah dikembalikan dengan bukti.')
      update.refundStatus = body.refund_resolution
      update.refundAmount = o.totalAmount
      update.moneyReviewRequired = false
      update.refundReason = identityNote
      if (body.refund_resolution === 'COMPLETED') {
        update.refundReference = commerceText(body.refund_reference, 'Referensi refund historis', 500)
        update.refundMethod = 'HISTORICAL_RECONCILIATION'
        update.refundedAt = now
      }
    }
    let detail: Record<string, unknown> = { reconciliation_key: reconciliationKey, identity_source: identitySource, identity_note: identityNote, refund_resolution: update.refundStatus ?? o.refundStatus }
    if (!terminal && o.status === 'REVIEW') {
      const fulfillment = commerceFulfillment(body.fulfillment)
      if (handoverStarted(o)) requireState(fulfillment.method === (o.fulfillment as Record<string, unknown> | null)?.method, 'Metode serah terima historis tidak boleh diubah setelah barang diserahkan.')
      const recipient = commerceRecord(body.fulfillment)
      if (recipient.recipient !== undefined) update.buyerName = commerceText(recipient.recipient, 'Nama penerima historis', 100)
      if (recipient.phone !== undefined) update.buyerPhone = commercePhone(recipient.phone, 'Telepon penerima historis')
      requireState(body.payment_method === 'CASH' || body.payment_method === 'QRIS', 'Metode pembayaran harus CASH/QRIS.')
      requireState(fulfillment.method !== 'DELIVERY' || body.payment_method === 'QRIS', 'Delivery wajib QRIS.')
      // Legacy funds/price stay fixed: historical external shipping is NOT billed again.
      const offer = offerPayload({ ...o, fulfillment }, { ...body, shipping_fee: body.shipping_fee ?? 0 })
      requireState(offer.shipping_fee === 0, 'Ongkir historis terpisah tidak ditambahkan ke tagihan lama. Catat ketentuan pada catatan penawaran.')
      const confirmationSource = commerceText(body.confirmation_source, 'Sumber persetujuan', 200)
      const confirmationNote = commerceText(body.confirmation_note, 'Catatan persetujuan', 2000)
      requireState(body.decision === 'ACCEPTED' || body.decision === 'OFFERED', 'Keputusan wajib ACCEPTED atau OFFERED.')
      requireState(body.decision !== 'OFFERED' || !handoverStarted(o), 'Barang historis sudah diserahkan; persetujuan offline nyata diperlukan.')
      const proof = await latestProof(tx, o.id)
      const paymentExpiry = body.decision === 'ACCEPTED' && body.payment_method === 'QRIS' && o.paymentStatus !== 'PAID' && !proof && !handoverStarted(o) ? new Date(now.getTime() + Number(useRuntimeConfig().orderTtlMinutes ?? 120) * 60_000) : null
      await tx.insert(orderOffers).values({ orderId: o.id, version: offer.version, payload: offer })
      Object.assign(update, { status: body.decision, fulfillment, paymentMethod: body.payment_method, offerVersion: offer.version, offer, offeredAt: now, acceptedAt: body.decision === 'ACCEPTED' ? now : null, shippingFee: '0', productAmount: o.totalAmount, reservationExpiresAt: body.decision === 'OFFERED' ? new Date(now.getTime() + 120 * 60_000) : null, paymentExpiresAt: paymentExpiry, pickupExpiresAt: offer.pickup_deadline ? new Date(offer.pickup_deadline) : null, expiresAt: o.paymentStatus === 'PAID' || proof ? null : body.decision === 'OFFERED' ? new Date(now.getTime() + 120 * 60_000) : paymentExpiry ?? (offer.pickup_deadline ? new Date(offer.pickup_deadline) : null) })
      detail = { ...detail, offer, confirmation_source: confirmationSource, confirmation_note: confirmationNote, decision: body.decision, historical_shipping_separate: true }
    }
    // Retain legacy flag to label reconstructed snapshots/history and allow identity recovery.
    await tx.update(orders).set(update).where(eq(orders.id, o.id))
    await commerceEvent(tx, o.id, actor, 'ORDER_RECONCILED', 'Toko mencatat hasil pemeriksaan identitas dan ketentuan transaksi historis.', detail)
    return
  }
  if (action === 'refund') {
    requireState(settled(o), 'Dana masuk harus diverifikasi dahulu; refund tidak menghapus fakta pembayaran.')
    requireState(o.refundStatus !== 'RECONCILE', 'Rekonsiliasi kewajiban refund historis dahulu.')
    const amount = commerceMoney(body.amount, 'Nominal refund')
    requireState(amount === Number(o.totalAmount), 'Hanya refund penuh seluruh tagihan yang didukung; kasus sebagian dicatat sebagai masalah.')
    const reason = commerceText(body.reason, 'Alasan refund', 2000)
    const method = commerceText(body.method, 'Metode refund', 200)
    const reference = commerceText(body.reference, 'Referensi pengembalian dana', 500, body.step === 'COMPLETE')
    if (o.refundStatus === 'COMPLETED') {
      requireState(body.step === 'COMPLETE' && amount === Number(o.refundAmount) && reference === o.refundReference && method === o.refundMethod && reason === o.refundReason, 'Refund sudah tercatat dengan rincian berbeda.'); return
    }
    requireState(o.status === 'CANCELLED' || o.status === 'RETURNED' || handoverStarted(o), 'Pesanan aktif sebelum penyerahan harus dibatalkan dahulu untuk refund.')
    requireState(body.step === 'REQUIRE' || body.step === 'COMPLETE', 'Langkah refund wajib REQUIRE atau COMPLETE.')
    if (body.step === 'REQUIRE' && o.refundStatus === 'REQUIRED' && amount === Number(o.refundAmount) && reason === o.refundReason && method === o.refundMethod && (reference || null) === o.refundReference) return
    await tx.update(orders).set({ refundStatus: body.step === 'COMPLETE' ? 'COMPLETED' : 'REQUIRED', refundAmount: String(amount), refundReason: reason, refundMethod: method, refundReference: reference || null, refundedAt: body.step === 'COMPLETE' ? now : null }).where(eq(orders.id, o.id))
    await commerceEvent(tx, o.id, actor, body.step === 'COMPLETE' ? 'REFUND_COMPLETED' : 'REFUND_REQUIRED', body.step === 'COMPLETE' ? 'Toko mencatat pengembalian seluruh dana telah dilakukan.' : 'Toko mencatat kewajiban pengembalian seluruh dana.', { amount, method, reference: reference || null, reason })
    return
  }
  if (action === 'return') {
    requireState(handoverStarted(o) && ['ACCEPTED', 'COMPLETED', 'RETURNED', 'REVIEW'].includes(o.status), 'Retur hanya untuk barang yang sudah diserahkan.')
    const step = body.step
    requireState(['APPROVE', 'RECEIVE', 'INSPECT', 'COMPLETE'].includes(String(step)), 'Langkah retur tidak valid.')
    const note = commerceText(body.note, 'Catatan retur', 2000, step !== 'APPROVE')
    const detail = { ...o.returnDetail }
    if (step === 'APPROVE') {
      const reason = commerceText(body.reason, 'Alasan retur', 2000)
      if (o.returnStatus !== 'NONE') { requireState(detail.reason === reason, 'Retur telah disetujui dengan alasan berbeda.'); return }
      detail.reason = reason; detail.approved_at = now.toISOString(); detail.approved_by = actor.id
      await tx.update(orders).set({ returnStatus: 'APPROVED', returnDetail: detail }).where(eq(orders.id, o.id))
      await commerceEvent(tx, o.id, actor, 'RETURN_APPROVED', 'Toko menyetujui retur seluruh pesanan; menunggu barang kembali.', { reason })
      return
    }
    if (step === 'RECEIVE') {
      if (['RECEIVED', 'INSPECTED', 'COMPLETED'].includes(o.returnStatus)) return
      requireState(o.returnStatus === 'APPROVED', 'Retur harus disetujui dahulu.')
      detail.received_at = now.toISOString(); detail.received_note = note
      await tx.update(orders).set({ returnStatus: 'RECEIVED', returnDetail: detail }).where(eq(orders.id, o.id))
      await commerceEvent(tx, o.id, actor, 'RETURN_RECEIVED', 'Toko menerima seluruh barang retur; stok belum ditambah.', { note })
      return
    }
    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, o.id))
    let dispositions: Array<{ product_id: string, restock: boolean, note: string }>
    if (step === 'COMPLETE' && !body.dispositions && Array.isArray(detail.dispositions)) dispositions = detail.dispositions as typeof dispositions
    else {
      requireState(Array.isArray(body.dispositions) && body.dispositions.length === items.length, 'Disposition seluruh produk wajib diisi.')
      dispositions = body.dispositions.map(value => {
        const row = commerceRecord(value)
        if (typeof row.restock !== 'boolean') throw new OrderError('VALIDATION', 'restock wajib boolean.')
        return { product_id: commerceUuid(row.product_id, 'Produk retur'), restock: row.restock, note: commerceText(row.note, 'Hasil pemeriksaan produk', 1000) }
      }).sort((a, b) => a.product_id.localeCompare(b.product_id))
      requireState(new Set(dispositions.map(d => d.product_id)).size === items.length && dispositions.every(d => items.some(i => i.productId === d.product_id)), 'Produk retur harus persis sesuai seluruh item pesanan.')
    }
    if (step === 'INSPECT') {
      if (o.returnStatus === 'INSPECTED' || o.returnStatus === 'COMPLETED') { requireState(JSON.stringify(detail.dispositions) === JSON.stringify(dispositions), 'Hasil pemeriksaan sudah terkunci.'); return }
      requireState(o.returnStatus === 'RECEIVED', 'Barang harus diterima toko sebelum diperiksa.')
      detail.dispositions = dispositions; detail.inspected_at = now.toISOString(); detail.inspection_note = note
      await tx.update(orders).set({ returnStatus: 'INSPECTED', returnDetail: detail }).where(eq(orders.id, o.id))
      await commerceEvent(tx, o.id, actor, 'RETURN_INSPECTED', 'Toko selesai memeriksa barang retur; penambahan stok hanya saat retur dituntaskan.', { note, dispositions })
      return
    }
    if (o.returnStatus === 'COMPLETED') { requireState(JSON.stringify(detail.dispositions) === JSON.stringify(dispositions), 'Retur sudah dituntaskan dengan hasil berbeda.'); return }
    const neverReturned = o.returnStatus === 'APPROVED' && dispositions.every(d => !d.restock)
    requireState(o.returnStatus === 'INSPECTED' || neverReturned, 'Retur harus diperiksa; barang tidak kembali hanya dapat selesai tanpa restock.')
    if (!neverReturned) requireState(JSON.stringify(detail.dispositions) === JSON.stringify(dispositions), 'Disposition tidak boleh diubah setelah pemeriksaan.')
    if (items.length) await tx.execute(sql`SELECT id FROM products WHERE id IN (${sql.join(items.map(i => sql`${i.productId}::uuid`), sql`, `)}) ORDER BY id FOR UPDATE`)
    for (const item of items) if (dispositions.find(d => d.product_id === item.productId)?.restock) await tx.insert(inventoryTransactions).values({ productId: item.productId, type: 'ADJUSTMENT', movement: 'IN', referenceType: 'RETURN', quantity: item.quantity, referenceId: o.id, actorId: actor.id }).onConflictDoNothing()
    Object.assign(detail, { dispositions, completed_at: now.toISOString(), completion_note: note, never_returned: neverReturned })
    await tx.update(orders).set({ status: 'RETURNED', returnStatus: 'COMPLETED', returnDetail: detail, ...(o.paymentStatus === 'PAID' && o.refundStatus !== 'COMPLETED' ? { refundStatus: 'REQUIRED', refundAmount: o.totalAmount, refundReason: String(detail.reason) } : {}) }).where(eq(orders.id, o.id))
    await commerceEvent(tx, o.id, actor, 'ORDER_RETURNED', neverReturned ? 'Penanganan retur dituntaskan tanpa barang kembali dan tanpa penambahan stok.' : 'Retur seluruh pesanan dituntaskan; hanya barang layak jual ditambahkan ke stok.', { note, dispositions, never_returned: neverReturned })
    return
  }
  throw new OrderError('NOT_FOUND', 'Tindakan penyelesaian tidak ditemukan.')
}
