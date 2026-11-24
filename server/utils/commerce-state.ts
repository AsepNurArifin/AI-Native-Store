import { and, eq, sql } from 'drizzle-orm'
import { inventoryTransactions, orderItems, orderIssues, orderPaymentProofs, orders } from '../database/schema'
import type { CommerceActor } from '../../shared/commerce'
import type { DbLike } from './db'
import { OrderError } from './errors'
import { commerceEvent } from './commerce-events'

export type OrderRow = typeof orders.$inferSelect
export const handoverStarted = (o: OrderRow) => ['SHIPPING', 'DELIVERED', 'RECEIVED', 'PICKED_UP'].includes(o.fulfillmentStatus)
export const deliveryOrder = (o: { fulfillment: unknown }) => !!o.fulfillment && typeof o.fulfillment === 'object' && (o.fulfillment as Record<string, unknown>).method === 'DELIVERY'
export const settled = (o: OrderRow) => o.paymentStatus === 'PAID' && (o.paymentMethod !== 'QRIS' || o.paymentReview === 'VERIFIED')
export const active = (o: OrderRow) => ['REQUESTED', 'OFFERED', 'ACCEPTED', 'REVIEW'].includes(o.status)
export function deadline(o: OrderRow) {
  if (o.status === 'REQUESTED' || o.status === 'OFFERED') return o.reservationExpiresAt
  if (o.status === 'ACCEPTED') return o.paymentMethod === 'CASH' ? o.pickupExpiresAt : o.paymentExpiresAt
  return null
}
export async function latestProof(db: DbLike, id: string) {
  return (await db.select({ id: orderPaymentProofs.id, revision: orderPaymentProofs.revision, requestKey: orderPaymentProofs.requestKey, digest: orderPaymentProofs.digest, mime: orderPaymentProofs.mime, size: orderPaymentProofs.size, submittedAt: orderPaymentProofs.submittedAt, reviewStatus: orderPaymentProofs.reviewStatus, reviewNote: orderPaymentProofs.reviewNote, reviewedAt: orderPaymentProofs.reviewedAt }).from(orderPaymentProofs).where(eq(orderPaymentProofs.orderId, id)).orderBy(sql`${orderPaymentProofs.revision} desc`).limit(1))[0]
}
export async function openIssues(db: DbLike, id: string) {
  return db.select().from(orderIssues).where(and(eq(orderIssues.orderId, id), eq(orderIssues.status, 'OPEN')))
}
export async function lockOrder(db: DbLike, id: string) {
  await db.execute(sql`SELECT id FROM orders WHERE id = ${id}::uuid FOR UPDATE`)
  const [o] = await db.select().from(orders).where(eq(orders.id, id)).limit(1)
  if (!o) throw new OrderError('ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.')
  return o
}
export function requireState(condition: unknown, message = 'Tindakan tidak tersedia pada keadaan pesanan ini.'): asserts condition {
  if (!condition) throw new OrderError('INVALID_STATE', message)
}
export async function cancelReservedOrder(db: DbLike, o: OrderRow, actor: CommerceActor, reason: string) {
  if (o.status === 'CANCELLED') return false
  requireState(active(o) && !handoverStarted(o), 'Barang sudah diserahkan atau pesanan terminal; gunakan penanganan masalah/retur.')
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, o.id))
  // Lock product IDs in the same stable order as checkout and return.
  if (items.length) await db.execute(sql`SELECT id FROM products WHERE id IN (${sql.join(items.map(i => sql`${i.productId}::uuid`), sql`, `)}) ORDER BY id FOR UPDATE`)
  for (const item of items) await db.insert(inventoryTransactions).values({ productId: item.productId, type: 'ADJUSTMENT', movement: 'IN', referenceType: 'CANCELLATION', referenceId: o.id, quantity: item.quantity, actorId: actor.kind === 'OWNER' ? actor.id : null }).onConflictDoNothing()
  const proof = await latestProof(db, o.id)
  const moneyReview = o.paymentStatus !== 'PAID' && (!!proof || o.moneyReviewRequired)
  await db.update(orders).set({ status: 'CANCELLED', cancelledAt: new Date(), cancellationReason: reason, expiresAt: null, refundStatus: o.paymentStatus === 'PAID' ? 'REQUIRED' : o.refundStatus, refundAmount: o.paymentStatus === 'PAID' ? o.totalAmount : o.refundAmount, refundReason: o.paymentStatus === 'PAID' ? reason : o.refundReason, moneyReviewRequired: moneyReview }).where(eq(orders.id, o.id))
  if (moneyReview && !(await openIssues(db, o.id)).some(i => i.kind === 'PAYMENT')) await db.insert(orderIssues).values({ orderId: o.id, kind: 'PAYMENT', message: 'Pesanan batal; bukti/dana pembayaran tetap memerlukan pemeriksaan toko.', status: 'OPEN' })
  await commerceEvent(db, o.id, actor, 'ORDER_CANCELLED', `Pesanan dibatalkan: ${reason}`, { reason, refund_required: o.paymentStatus === 'PAID', money_review_required: moneyReview })
  return true
}
export async function completeIfEligible(db: DbLike, id: string, actor: CommerceActor) {
  const [o] = await db.select().from(orders).where(eq(orders.id, id)).limit(1)
  if (!o || o.status !== 'ACCEPTED' || !settled(o) || o.refundStatus !== 'NONE' || o.returnStatus !== 'NONE' || !['RECEIVED', 'PICKED_UP'].includes(o.fulfillmentStatus) || (await openIssues(db, id)).length) return
  await db.update(orders).set({ status: 'COMPLETED', completedAt: new Date(), expiresAt: null }).where(eq(orders.id, id))
  await commerceEvent(db, id, actor, 'ORDER_COMPLETED', 'Pesanan selesai: pembayaran dan serah terima telah dikonfirmasi.')
}

/** One source for UI permissions and mutation guards. Replays checked separately. */
export function allowedActions(o: OrderRow, kind: 'OWNER' | 'BUYER' | 'LINK', hasProof: boolean, issues: number): string[] {
  if (kind === 'LINK') return []
  const result = ['private-link']
  if (kind === 'BUYER') {
    result.push('issues')
    if (o.status === 'OFFERED') result.push('accept')
    if (o.paymentMethod === 'QRIS' && o.paymentStatus !== 'PAID' && ['ACCEPTED', 'CANCELLED'].includes(o.status)) result.push('payment-proof')
    if (active(o) && !handoverStarted(o) && o.paymentStatus !== 'PAID' && !hasProof && !o.moneyReviewRequired && o.status !== 'REVIEW') result.push('cancel')
    if (o.status === 'ACCEPTED' && deliveryOrder(o) && ['SHIPPING', 'DELIVERED'].includes(o.fulfillmentStatus) && settled(o)) result.push('receive')
    return result
  }
  result.push('notifications')
  if (o.legacyReview || o.status === 'REVIEW' || o.refundStatus === 'RECONCILE') result.push('reconcile')
  if (issues) result.push('issues')
  if (['REQUESTED', 'OFFERED'].includes(o.status)) result.push('offer')
  if (active(o) && !handoverStarted(o)) result.push('cancel')
  if ((o.paymentStatus !== 'PAID' || (o.paymentMethod === 'QRIS' && o.paymentReview !== 'VERIFIED')) && (o.status === 'ACCEPTED' || ((o.status === 'CANCELLED' || o.status === 'REVIEW') && (hasProof || o.moneyReviewRequired)))) result.push('pay')
  if (hasProof && o.paymentStatus !== 'PAID') result.push('reject-proof')
  if (o.status === 'ACCEPTED' && o.returnStatus === 'NONE' && !issues && !o.moneyReviewRequired) {
    const canPrepare = settled(o) || (!deliveryOrder(o) && o.paymentMethod === 'CASH')
    if (o.fulfillmentStatus === 'NOT_READY' && canPrepare) result.push('prepare')
    if (o.fulfillmentStatus === 'PREPARING' && canPrepare) result.push('ready')
    if (o.fulfillmentStatus === 'READY' && settled(o)) result.push(deliveryOrder(o) ? 'ship' : 'pickup')
    if (deliveryOrder(o) && ['SHIPPING', 'DELIVERED'].includes(o.fulfillmentStatus) && settled(o)) result.push('receipt')
  }
  if (o.status === 'ACCEPTED' && deliveryOrder(o) && o.fulfillmentStatus === 'SHIPPING') result.push('courier-delivered')
  if (handoverStarted(o) && ['ACCEPTED', 'COMPLETED', 'RETURNED', 'REVIEW'].includes(o.status) && o.returnStatus !== 'COMPLETED') result.push('return')
  if (settled(o) && o.refundStatus !== 'COMPLETED' && (o.status === 'CANCELLED' || o.status === 'RETURNED' || handoverStarted(o))) result.push('refund')
  return result
}
