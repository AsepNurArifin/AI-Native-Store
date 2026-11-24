import { getSummary } from '../../../utils/summary'
import { apiError } from '../../../utils/errors'

/** Possession of a quote permits reading its items only, never accessing an order. */
export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  setResponseHeader(event, 'Referrer-Policy', 'no-referrer')
  setResponseHeader(event, 'X-Robots-Tag', 'noindex, nofollow')
  const ref = String(getQuery(event).ref || '')
  if (!/^[0-9a-f]{32}$/i.test(ref)) apiError(422, 'VALIDATION', 'Referensi ringkasan tidak valid.')
  const summary = await getSummary(getDb(), ref)
  if (!summary) apiError(410, 'SUMMARY_EXPIRED', 'Ringkasan sudah kedaluwarsa. Ulangi pencarian produk.')
  return {
    summary_ref: summary.summary_ref,
    items: summary.items.map(item => ({ product_id: item.product_id, quantity: item.quantity })),
    quoted_total: summary.total,
    quoted_at: summary.quoted_at ?? null
  }
})
