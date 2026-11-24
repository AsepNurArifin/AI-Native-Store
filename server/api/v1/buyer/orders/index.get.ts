import { and, desc, eq, isNull, or } from 'drizzle-orm'
import { orders } from '../../../../database/schema'
import { requireBuyer } from '../../../../utils/buyer-access'
import { expireStaleOrders } from '../../../../utils/business'
import { privateCommerceHeaders } from '../../../../utils/commerce-http'
import { commerceOrdersOut } from '../../../../utils/commerce-projection'
import { apiError } from '../../../../utils/errors'

export default defineEventHandler(async event => {
  privateCommerceHeaders(event)
  const buyer = await requireBuyer(event)
  const db = getDb()
  await expireStaleOrders(db)
  const query = getQuery(event)
  const page = Math.max(1, Number(query.page || 1))
  const size = Math.min(100, Math.max(1, Number(query.page_size || 20)))
  if (!Number.isSafeInteger(page) || !Number.isSafeInteger(size)) apiError(422, 'VALIDATION', 'Pagination tidak valid.')
  const rows = await db.select().from(orders).where(or(eq(orders.buyerId, buyer.id), and(isNull(orders.buyerId), eq(orders.buyerEmail, buyer.email), eq(orders.legacyReview, true)))).orderBy(desc(orders.createdAt)).limit(size).offset((page - 1) * size)
  return await commerceOrdersOut(db, rows, 'BUYER')
})
