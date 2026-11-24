import { and, eq, inArray, lt, or } from 'drizzle-orm'
import { orders } from '../database/schema'
import type { DbLike } from './db'
import { cancelReservedOrder, deadline, handoverStarted, latestProof, lockOrder } from './commerce-state'
import { sendOrderNotifications } from './commerce-events'

export async function expireCommerceOrders(db: DbLike): Promise<number> {
  const now = new Date()
  const candidates = await db.select({ id: orders.id }).from(orders).where(and(eq(orders.paymentStatus, 'UNPAID'), inArray(orders.status, ['REQUESTED', 'OFFERED', 'ACCEPTED']), or(lt(orders.reservationExpiresAt, now), lt(orders.paymentExpiresAt, now), lt(orders.pickupExpiresAt, now))))
  const changed: string[] = []
  for (const row of candidates) {
    await db.transaction(async tx => {
      const o = await lockOrder(tx, row.id)
      const expires = deadline(o)
      if (o.paymentStatus === 'PAID' || handoverStarted(o) || !expires || expires > new Date() || o.moneyReviewRequired || await latestProof(tx, o.id)) return
      if (await cancelReservedOrder(tx, o, { kind: 'SYSTEM', id: 'expiry' }, 'Batas waktu pesanan berakhir tanpa bukti pembayaran.')) changed.push(o.id)
    })
  }
  await sendOrderNotifications(db, changed)
  return changed.length
}
