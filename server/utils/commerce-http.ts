import { and, eq } from 'drizzle-orm'
import type { H3Event } from 'h3'
import { orderNotifications, orders } from '../database/schema'
import { requireBuyer, issueOrderLink } from './buyer-access'
import { requireOwner } from './auth'
import { apiError, isUuid, OrderError, toOrderHttpCode } from './errors'
import type { CommerceActor } from '../../shared/commerce'
import { expireStaleOrders, invalidateStockCache } from './business'
import { commerceOrderOut, commerceOrdersOut } from './commerce-projection'
import { lockOrder } from './commerce-state'
import { transitionOrder } from './commerce-actions'
import { resolveOrder } from './commerce-resolution'
import { sendOrderNotifications } from './commerce-events'
import { readCheckoutInput } from './payment-proof'

export function privateCommerceHeaders(event: H3Event) {
  setResponseHeader(event, 'Cache-Control', 'private, no-store, max-age=0')
  setResponseHeader(event, 'Vary', 'Cookie, Authorization')
  setResponseHeader(event, 'X-Robots-Tag', 'noindex, nofollow')
  setResponseHeader(event, 'Referrer-Policy', 'no-referrer')
  setResponseHeader(event, 'X-Content-Type-Options', 'nosniff')
}
export function commerceId(event: H3Event): string {
  const id = String(getRouterParam(event, 'id') || '')
  if (!isUuid(id)) apiError(404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.')
  return id
}
export function commerceHttpError(error: unknown): never {
  if (error instanceof OrderError) apiError(toOrderHttpCode(error.code), error.code, error.message, error.details)
  const response = error as { statusCode?: number, data?: { detail?: { code?: unknown } } }
  if (typeof response?.data?.detail?.code === 'string' || (response?.statusCode && response.statusCode >= 400 && response.statusCode < 500)) throw error
  apiError(503, 'COMMERCE_UNAVAILABLE', 'Layanan pesanan sedang bermasalah. Muat ulang atau ulangi dengan idempotency key yang sama.')
}
/** Explicit OWNER-linked historical email can bind only an already verified session. */
export async function authorizeBuyerOrder(event: H3Event, id: string, mutating = false): Promise<CommerceActor> {
  const buyer = await requireBuyer(event, mutating)
  const db = getDb()
  await db.transaction(async tx => {
    const order = await lockOrder(tx, id)
    if (order.buyerId !== buyer.id && !(order.buyerId === null && order.buyerEmail === buyer.email)) apiError(404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.')
    if (!order.buyerId) await tx.update(orders).set({ buyerId: buyer.id }).where(eq(orders.id, id))
  })
  return { kind: 'BUYER', id: buyer.id, email: buyer.email }
}
export async function commerceMutation(event: H3Event, owner: boolean, explicitAction?: string) {
  privateCommerceHeaders(event)
  const id = commerceId(event)
  const action = explicitAction ?? String(getRouterParam(event, 'action') || '')
  const allowed = owner ? ['offer', 'pay', 'reject-proof', 'prepare', 'ready', 'ship', 'courier-delivered', 'receipt', 'pickup', 'cancel', 'reconcile', 'issues', 'return', 'refund', 'private-link', 'notifications'] : ['accept', 'payment-proof', 'cancel', 'receive', 'issues', 'private-link']
  if (!allowed.includes(action)) apiError(404, 'NOT_FOUND', 'Tindakan pesanan tidak ditemukan.')
  let actor: CommerceActor
  const db = getDb()
  try {
    actor = owner ? { kind: 'OWNER', id: (await requireOwner(event)).id } : await authorizeBuyerOrder(event, id, true)
    const { input: body, proof } = await readCheckoutInput(event)
    if (proof && action !== 'payment-proof') apiError(422, 'VALIDATION', 'Bukti hanya diunggah melalui aksi payment-proof.')
    await expireStaleOrders(db)
    if (action === 'private-link') {
      // Owner authorization above; buyer authorization repeated under the issuance lock internally.
      if (!(await commerceOrderOut(db, id))) apiError(404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.')
      return await issueOrderLink(event, db, id, actor.kind === 'BUYER' ? actor.id : undefined)
    }
    if (action === 'notifications') {
      const notificationId = body.notification_id
      if (!isUuid(notificationId)) apiError(422, 'VALIDATION', 'notification_id wajib UUID.')
      const [notification] = await db.select({ id: orderNotifications.id }).from(orderNotifications).where(and(eq(orderNotifications.id, notificationId as string), eq(orderNotifications.orderId, id))).limit(1)
      if (!notification) apiError(404, 'NOT_FOUND', 'Notifikasi tidak ditemukan pada pesanan ini.')
      await sendOrderNotifications(db, [id], notification.id)
    }
    else await db.transaction(async tx => {
      const o = await lockOrder(tx, id)
      if (actor.kind === 'BUYER' && o.buyerId !== actor.id) apiError(404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.')
      if (['reconcile', 'return', 'refund'].includes(action)) await resolveOrder(tx, o, actor, action, body)
      else await transitionOrder(tx, o, actor, action, body, proof ? { data: proof.data, mime: proof.type || '' } : undefined)
    })
    if (action === 'cancel' || action === 'return' || action === 'payment-proof') invalidateStockCache()
    await sendOrderNotifications(db, [id])
    if (owner) return await commerceOrderOut(db, id)
    return await db.transaction(async tx => {
      const o = await lockOrder(tx, id)
      if (o.buyerId !== actor.id) apiError(404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.')
      return (await commerceOrdersOut(tx, [o], 'BUYER'))[0]
    })
  }
  catch (error) { commerceHttpError(error) }
}
