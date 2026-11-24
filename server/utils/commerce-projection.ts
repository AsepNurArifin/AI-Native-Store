import { eq, inArray } from 'drizzle-orm'
import { customers, orderEvents, orderItems, orderIssues, orderNotifications, orderPaymentProofs, orders } from '../database/schema'
import type { CommerceOrder, CommerceProof, CommerceEvent, CommerceIssue, CommerceFulfillment } from '../../shared/commerce'
import type { DbLike } from './db'
import { allowedActions } from './commerce-state'

/** Batch metadata-only projection. No payment bytes or access credentials selected. */
export async function commerceOrdersOut(db: DbLike, rows: Array<typeof orders.$inferSelect>, access: 'OWNER' | 'BUYER' | 'LINK' = 'OWNER'): Promise<CommerceOrder[]> {
  if (!rows.length) return []
  const ids = rows.map(o => o.id)
  const [items, customersRows, proofs, issues, events, notifications] = await Promise.all([
    db.select().from(orderItems).where(inArray(orderItems.orderId, ids)),
    db.select().from(customers).where(inArray(customers.id, [...new Set(rows.map(o => o.customerId))])),
    db.select({ id: orderPaymentProofs.id, orderId: orderPaymentProofs.orderId, revision: orderPaymentProofs.revision, mime: orderPaymentProofs.mime, size: orderPaymentProofs.size, submittedAt: orderPaymentProofs.submittedAt, reviewStatus: orderPaymentProofs.reviewStatus, reviewNote: orderPaymentProofs.reviewNote, reviewedAt: orderPaymentProofs.reviewedAt }).from(orderPaymentProofs).where(inArray(orderPaymentProofs.orderId, ids)),
    db.select().from(orderIssues).where(inArray(orderIssues.orderId, ids)),
    db.select().from(orderEvents).where(inArray(orderEvents.orderId, ids)),
    db.select({ id: orderNotifications.id, orderId: orderNotifications.orderId, status: orderNotifications.status, subject: orderNotifications.subject, createdAt: orderNotifications.createdAt, sentAt: orderNotifications.sentAt, error: orderNotifications.error }).from(orderNotifications).where(inArray(orderNotifications.orderId, ids))
  ])
  const iso = (d: Date | null) => d?.toISOString() ?? null
  const customerMap = new Map(customersRows.map(c => [c.id, c]))
  return rows.map(o => {
    const customer = customerMap.get(o.customerId)
    const proofRows = proofs.filter(p => p.orderId === o.id).sort((a, b) => b.revision - a.revision)
    const issueRows = issues.filter(i => i.orderId === o.id).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    const proofView: CommerceProof[] = proofRows.map(p => ({ id: p.id, revision: p.revision, mime: p.mime, size: p.size, submitted_at: p.submittedAt.toISOString(), review_status: p.reviewStatus as CommerceProof['review_status'], review_note: p.reviewNote, reviewed_at: iso(p.reviewedAt) }))
    const eventView: CommerceEvent[] = events.filter(e => e.orderId === o.id).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map(e => ({ id: e.id, type: e.type, actor: e.actor as CommerceEvent['actor'], message: e.message, detail: e.detail, created_at: e.createdAt.toISOString() }))
    const issueView: CommerceIssue[] = issueRows.map(i => ({ id: i.id, kind: i.kind, message: i.message, status: i.status as CommerceIssue['status'], response: i.response, resolution: i.resolution, created_at: i.createdAt.toISOString(), updated_at: i.updatedAt.toISOString(), closed_at: iso(i.closedAt) }))
    if (access === 'BUYER') {
      for (const event of eventView) if (event.type === 'ORDER_RECONCILED') event.detail = { offer: event.detail.offer, decision: event.detail.decision, historical_shipping_separate: event.detail.historical_shipping_separate }
    }
    const fulfillment = o.fulfillment as CommerceFulfillment | null
    const view: CommerceOrder = {
      id: o.id, customer_id: o.customerId, status: o.status as CommerceOrder['status'],
      buyer: { name: o.buyerName ?? customer?.name ?? 'Pembeli', contact: o.buyerContact ?? null, phone: o.buyerPhone ?? null, email: o.buyerEmail },
      payment_status: o.paymentStatus as CommerceOrder['payment_status'], payment_method: o.paymentMethod as CommerceOrder['payment_method'], payment_review: o.paymentReview as CommerceOrder['payment_review'], payment_review_note: o.paymentReviewNote, payment_proof: proofView[0] ?? null,
      fulfillment_status: o.fulfillmentStatus as CommerceOrder['fulfillment_status'], product_amount: Number(o.productAmount), shipping_fee: Number(o.shippingFee), total_amount: Number(o.totalAmount), offer_version: o.offerVersion, offer: o.offer,
      offered_at: iso(o.offeredAt), accepted_at: iso(o.acceptedAt), preparing_at: iso(o.preparingAt), ready_at: iso(o.readyAt), shipped_at: iso(o.shippedAt), delivered_at: iso(o.deliveredAt), received_at: iso(o.receivedAt), picked_up_at: iso(o.pickedUpAt), confirmation_source: o.confirmationSource,
      paid_at: iso(o.paidAt), expires_at: iso(o.expiresAt), reservation_expires_at: iso(o.reservationExpiresAt), payment_expires_at: iso(o.paymentExpiresAt), pickup_expires_at: iso(o.pickupExpiresAt), review_due_at: iso(o.reviewDueAt), cancellation_reason: o.cancellationReason,
      refund_status: o.refundStatus as CommerceOrder['refund_status'], refund_amount: o.refundAmount === null ? null : Number(o.refundAmount), refund_reference: o.refundReference, refund_method: o.refundMethod, refund_reason: o.refundReason, refunded_at: iso(o.refundedAt), return_status: o.returnStatus as CommerceOrder['return_status'], return_detail: o.returnDetail, legacy_review: o.legacyReview, money_review_required: o.moneyReviewRequired,
      conversation_id: o.conversationId, channel_origin: o.channelOrigin, promotion_snapshot: o.promotionSnapshot as Record<string, unknown> | null, fulfillment,
      created_at: o.createdAt.toISOString(), completed_at: iso(o.completedAt), cancelled_at: iso(o.cancelledAt),
      items: items.filter(i => i.orderId === o.id).map(i => ({ id: i.id, product_id: i.productId, name: i.productName, quantity: i.quantity, price_at_order: Number(i.priceAtOrder), line_total: Number(i.lineTotal), product_snapshot: i.productSnapshot, snapshot_source: i.snapshotSource as 'ORIGINAL' | 'MIGRATED' })),
      proofs: proofView, issues: issueView, events: eventView,
      notifications: notifications.filter(n => n.orderId === o.id).map(n => ({ id: n.id, status: n.status as CommerceOrder['notifications'][number]['status'], subject: n.subject, created_at: n.createdAt.toISOString(), sent_at: iso(n.sentAt), ...(access === 'OWNER' ? { error: n.error } : {}) })),
      actions: allowedActions(o, access, proofRows.length > 0, issueRows.filter(i => i.status === 'OPEN').length), access
    }
    if (access === 'LINK') {
      view.buyer = { name: 'Pembeli', contact: null, phone: null, email: null }
      view.customer_id = ''
      view.fulfillment = fulfillment ? { method: fulfillment.method } : null
      view.proofs = []; view.payment_proof = null; view.payment_method = null; view.payment_review_note = null; view.issues = []; view.notifications = []
      const labels: Record<string, string> = { ORDER_CREATED: 'Pesanan tercatat.', ORDER_OFFERED: 'Penawaran tersedia.', ORDER_ACCEPTED: 'Kesepakatan disetujui.', ORDER_PREPARING: 'Barang sedang disiapkan.', ORDER_READY: 'Barang siap diserahkan.', ORDER_SHIPPED: 'Barang diserahkan ke kurir.', COURIER_DELIVERED: 'Laporan kurir telah mengantar tercatat.', ORDER_RECEIVED: 'Penerimaan barang dikonfirmasi.', ORDER_PICKED_UP: 'Pengambilan di toko tercatat.', ORDER_COMPLETED: 'Pesanan selesai.', ORDER_CANCELLED: 'Pesanan dibatalkan.', ORDER_RETURNED: 'Penanganan retur selesai.', REFUND_REQUIRED: 'Pengembalian dana perlu ditindaklanjuti.', REFUND_COMPLETED: 'Pengembalian dana dicatat selesai.' }
      view.events = eventView.filter(e => labels[e.type]).map(e => ({ ...e, message: labels[e.type]!, detail: {} }))
      view.offer = null
      view.cancellation_reason = null; view.confirmation_source = null; view.refund_reference = null; view.refund_method = null; view.refund_reason = null; view.return_detail = {}; view.conversation_id = null
    }
    return view
  })
}
export async function commerceOrderOut(db: DbLike, id: string, access: 'OWNER' | 'BUYER' | 'LINK' = 'OWNER') {
  const rows = await db.select().from(orders).where(eq(orders.id, id)).limit(1)
  return (await commerceOrdersOut(db, rows, access))[0] ?? null
}
