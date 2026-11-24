import { expireStaleOrders } from '../../../../utils/business'
import { getBuyer, grantOrderLink } from '../../../../utils/buyer-access'
import { commerceHttpError, commerceId, privateCommerceHeaders } from '../../../../utils/commerce-http'
import { commerceOrdersOut } from '../../../../utils/commerce-projection'
import { lockOrder } from '../../../../utils/commerce-state'
import { apiError } from '../../../../utils/errors'

export default defineEventHandler(async event => {
  privateCommerceHeaders(event)
  const id = commerceId(event)
  const buyer = await getBuyer(event)
  const db = getDb()
  try {
    await expireStaleOrders(db)
    return await db.transaction(async tx => {
      const o = await lockOrder(tx, id)
      const owns = buyer && (o.buyerId === buyer.id || (o.buyerId === null && o.buyerEmail === buyer.email))
      const access = owns ? 'BUYER' : await grantOrderLink(event, id, tx) ? 'LINK' : null
      if (!access) apiError(404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan atau akses tidak tersedia.')
      return (await commerceOrdersOut(tx, [o], access))[0]
    })
  }
  catch (error) { commerceHttpError(error) }
})
