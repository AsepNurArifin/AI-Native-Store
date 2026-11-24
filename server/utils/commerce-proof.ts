import { and, desc, eq } from 'drizzle-orm'
import type { H3Event } from 'h3'
import { orderPaymentProofs } from '../database/schema'
import { requireOwner } from './auth'
import { authorizeBuyerOrder, commerceHttpError, commerceId, privateCommerceHeaders } from './commerce-http'
import { apiError, isUuid } from './errors'
import { expireStaleOrders } from './business'
import { lockOrder } from './commerce-state'

export async function commerceProofImage(event: H3Event, owner: boolean) {
  privateCommerceHeaders(event)
  const id = commerceId(event)
  const actor = owner ? { kind: 'OWNER', id: (await requireOwner(event)).id } : await authorizeBuyerOrder(event, id)
  const db = getDb()
  try {
    await expireStaleOrders(db)
    const proofId = getQuery(event).proof_id
    if (proofId !== undefined && !isUuid(proofId)) apiError(422, 'VALIDATION', 'proof_id wajib UUID.')
    const proof = await db.transaction(async tx => {
      const o = await lockOrder(tx, id)
      if (actor.kind === 'BUYER' && o.buyerId !== actor.id) apiError(404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.')
      const [image] = await tx.select().from(orderPaymentProofs).where(and(eq(orderPaymentProofs.orderId, id), proofId ? eq(orderPaymentProofs.id, String(proofId)) : undefined)).orderBy(desc(orderPaymentProofs.revision)).limit(1)
      if (!image) apiError(404, 'PAYMENT_PROOF_NOT_FOUND', 'Bukti pembayaran tidak ditemukan.')
      return image
    })
    setResponseHeader(event, 'Content-Type', proof.mime)
    setResponseHeader(event, 'Content-Length', proof.size)
    setResponseHeader(event, 'Content-Disposition', 'inline; filename="payment-proof"')
    return proof.data
  }
  catch (error) { commerceHttpError(error) }
}
