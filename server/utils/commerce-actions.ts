import { createHash } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { orderIssues, orderOffers, orderPaymentProofs, orders } from '../database/schema'
import type { CommerceActor, CommerceOffer } from '../../shared/commerce'
import type { DbLike } from './db'
import type { PaymentProofInput } from './payment-proof'
import { validatePaymentProof } from './payment-proof'
import { commerceEvent } from './commerce-events'
import { active, allowedActions, cancelReservedOrder, completeIfEligible, deadline, deliveryOrder, handoverStarted, latestProof, openIssues, requireState, type OrderRow } from './commerce-state'
import { commerceMoney, commerceText, commerceUuid } from './commerce-input'
import { OrderError } from './errors'
import { readStoreSettings } from './store-settings'

export function offerPayload(o: OrderRow, body: Record<string, unknown>): CommerceOffer {
  const fee = commerceMoney(body.shipping_fee, 'Ongkir')
  if (!deliveryOrder(o) && fee !== 0) throw new OrderError('VALIDATION', 'Pickup wajib ongkir nol.')
  const pickup = deliveryOrder(o) ? null : commerceText(body.pickup_deadline, 'Batas pengambilan', 100)
  if (pickup && (!Number.isFinite(Date.parse(pickup)) || Date.parse(pickup) <= Date.now())) throw new OrderError('VALIDATION', 'Batas pengambilan harus waktu mendatang yang valid.')
  return { shipping_fee: fee, courier: commerceText(body.courier, 'Kurir', 200, deliveryOrder(o)), fulfillment_window: commerceText(body.fulfillment_window, 'Window pemenuhan', 500), pickup_deadline: pickup ? new Date(pickup).toISOString() : null, notes: commerceText(body.notes, 'Catatan penawaran', 1000, false), version: o.offerVersion + 1 }
}

export async function transitionOrder(tx: DbLike, o: OrderRow, actor: CommerceActor, action: string, body: Record<string, unknown>, proofInput?: PaymentProofInput) {
  const proof = await latestProof(tx, o.id)
  const issues = await openIssues(tx, o.id)
  const now = new Date()
  // Replays must match the original target/version/revision, never overwrite timestamps.
  if (action === 'accept' && o.acceptedAt && body.offer_version === o.offerVersion && ['ACCEPTED', 'COMPLETED'].includes(o.status)) return
  if (action === 'cancel' && o.status === 'CANCELLED') { commerceText(body.reason, 'Alasan pembatalan'); return }
  if (action === 'cancel' && handoverStarted(o)) throw new OrderError('SHIPMENT_STARTED', 'Barang sudah diserahkan; gunakan penanganan masalah/retur, bukan pengembalian stok langsung.')
  if (action === 'cancel' && actor.kind === 'BUYER' && active(o) && (o.paymentStatus === 'PAID' || proof || o.moneyReviewRequired)) {
    const reason = commerceText(body.reason, 'Alasan permintaan pembatalan')
    if (!issues.some(issue => issue.kind === 'CANCELLATION' && issue.message === reason)) {
      await tx.insert(orderIssues).values({ orderId: o.id, kind: 'CANCELLATION', message: reason })
      await commerceEvent(tx, o.id, actor, 'ISSUE_OPENED', 'Pembeli meminta pembatalan; toko perlu memeriksa dana dan memutuskan.', { kind: 'CANCELLATION' }, false)
    }
    return
  }
  if (action === 'pay' && o.paymentStatus === 'PAID' && (o.paymentMethod !== 'QRIS' || o.paymentReview === 'VERIFIED')) {
    requireState(commerceMoney(body.received_amount, 'Dana diterima') === Number(o.totalAmount), 'Nominal diterima tidak sesuai tagihan.')
    if (o.paymentMethod === 'QRIS' && proof) requireState(body.proof_id === proof.id && proof.reviewStatus === 'VERIFIED', 'Bukti yang ditampilkan sudah berubah.')
    return
  }
  if (action === 'reject-proof' && proof && proof.id === body.proof_id && proof.reviewStatus === 'REJECTED' && proof.reviewNote === commerceText(body.reason, 'Alasan penolakan')) return
  if (action === 'payment-proof') {
    const key = commerceText(body.idempotency_key, 'Idempotency key', 64)
    if (!proofInput) throw new OrderError('PAYMENT_PROOF_REQUIRED', 'Unggah gambar bukti pembayaran.')
    const digest = createHash('sha256').update(proofInput.data).digest('hex')
    const [old] = await tx.select({ id: orderPaymentProofs.id, digest: orderPaymentProofs.digest, mime: orderPaymentProofs.mime }).from(orderPaymentProofs).where(and(eq(orderPaymentProofs.orderId, o.id), eq(orderPaymentProofs.requestKey, key))).limit(1)
    if (old) { requireState(old.digest === digest && old.mime === proofInput.mime, 'Key unggahan telah dipakai untuk gambar berbeda.'); return }
  }
  if (action === 'prepare' && o.preparingAt && ['ACCEPTED', 'COMPLETED'].includes(o.status)) return
  if (action === 'ready' && o.readyAt && ['ACCEPTED', 'COMPLETED'].includes(o.status)) return
  if (action === 'ship' && o.shippedAt && ['ACCEPTED', 'COMPLETED'].includes(o.status)) {
    const fulfillment = o.fulfillment as Record<string, unknown> | null
    requireState(fulfillment?.courier === commerceText(body.courier, 'Kurir', 200) && fulfillment?.reference === commerceText(body.reference, 'Referensi pemesanan/resi', 500), 'Data pengiriman telah tercatat berbeda.'); return
  }
  if (action === 'courier-delivered' && o.deliveredAt && ['ACCEPTED', 'COMPLETED'].includes(o.status)) { commerceText(body.source, 'Sumber laporan', 200); commerceText(body.note, 'Catatan laporan'); return }
  if (['receipt', 'receive', 'pickup'].includes(action) && (action === 'pickup' ? o.pickedUpAt : o.receivedAt) && ['ACCEPTED', 'COMPLETED'].includes(o.status)) { requireState(body.all_received === true, 'Konfirmasi seluruh barang wajib.'); return }
  if (action === 'issues' && actor.kind === 'BUYER') {
    const kind = commerceText(body.kind, 'Jenis masalah', 24)
    const message = commerceText(body.message, 'Keterangan masalah', 3000)
    if (!['CANCELLATION', 'PAYMENT', 'NOT_RECEIVED', 'WRONG_DAMAGED', 'OTHER'].includes(kind)) throw new OrderError('VALIDATION', 'Jenis masalah tidak valid.')
    if (issues.some(i => i.kind === kind && i.message === message)) return
    await tx.insert(orderIssues).values({ orderId: o.id, kind, message })
    await commerceEvent(tx, o.id, actor, 'ISSUE_OPENED', 'Pembeli melaporkan masalah pada pesanan.', { kind }, false)
    return
  }
  if (action === 'issues' && actor.kind === 'OWNER') {
    const issueId = commerceUuid(body.issue_id, 'Kasus')
    const [issue] = await tx.select().from(orderIssues).where(and(eq(orderIssues.id, issueId), eq(orderIssues.orderId, o.id))).limit(1)
    if (!issue) throw new OrderError('NOT_FOUND', 'Kasus tidak ditemukan.')
    const response = commerceText(body.response, 'Tanggapan', 3000)
    if (typeof body.close !== 'boolean') throw new OrderError('VALIDATION', 'close wajib boolean.')
    const resolution = commerceText(body.resolution, 'Hasil penyelesaian', 3000, body.close)
    if (issue.status === 'CLOSED') { requireState(body.close && issue.response === response && issue.resolution === resolution, 'Kasus telah ditutup.'); return }
    if (!body.close && issue.response === response && (issue.resolution ?? '') === resolution) return
    if (body.close && issue.kind === 'PAYMENT' && o.moneyReviewRequired) {
      // Explicit financial finding is required; closing unrelated issues cannot clear a hold.
      await tx.update(orders).set({ moneyReviewRequired: false, reviewDueAt: null }).where(eq(orders.id, o.id))
    }
    await tx.update(orderIssues).set({ response, resolution: resolution || null, status: body.close ? 'CLOSED' : 'OPEN', updatedAt: now, closedAt: body.close ? now : null }).where(eq(orderIssues.id, issue.id))
    await commerceEvent(tx, o.id, actor, 'ISSUE_RESPONSE', body.close ? 'Toko menutup kasus dengan hasil penyelesaian.' : 'Toko memberikan tanggapan atas masalah pesanan.', { issue_id: issue.id, response, resolution: resolution || null })
    if (body.close) await completeIfEligible(tx, o.id, actor)
    return
  }
  const expires = deadline(o)
  if (action === 'payment-proof' && o.status === 'ACCEPTED' && o.paymentStatus !== 'PAID' && !proof && !o.moneyReviewRequired && expires && expires <= now) {
    await cancelReservedOrder(tx, o, { kind: 'SYSTEM', id: 'expiry' }, 'Batas pembayaran berakhir sebelum bukti diterima.')
    o = { ...o, status: 'CANCELLED' }
  }
  if (o.paymentStatus !== 'PAID' && !proof && !o.moneyReviewRequired && expires && expires <= now && !['cancel', 'payment-proof', 'issues'].includes(action)) throw new OrderError('ORDER_EXPIRED', 'Batas waktu pesanan telah berakhir; muat ulang untuk memperbarui keadaan pesanan.')
  // Projection permission is authoritative for new transitions.
  requireState(allowedActions(o, actor.kind === 'BUYER' ? 'BUYER' : 'OWNER', !!proof, issues.length).includes(action))
  switch (action) {
    case 'offer': {
      if (!Number.isSafeInteger(body.expected_version)) throw new OrderError('VALIDATION', 'expected_version wajib bilangan bulat.')
      const offer = offerPayload(o, body)
      requireState(!o.legacyReview || offer.shipping_fee === 0, 'Ongkir historis terpisah tidak ditambahkan ke tagihan lama.')
      if (body.expected_version !== o.offerVersion) {
        if (body.expected_version === o.offerVersion - 1 && o.offer && offer.shipping_fee === o.offer.shipping_fee && offer.courier === o.offer.courier && offer.fulfillment_window === o.offer.fulfillment_window && offer.pickup_deadline === o.offer.pickup_deadline && offer.notes === o.offer.notes) return
        throw new OrderError('INVALID_STATE', 'Versi penawaran berubah; muat ulang sebelum merevisi.')
      }
      await tx.insert(orderOffers).values({ orderId: o.id, version: offer.version, payload: offer })
      await tx.update(orders).set({ status: 'OFFERED', offerVersion: offer.version, offer, offeredAt: now, shippingFee: String(offer.shipping_fee), totalAmount: String(Number(o.productAmount) + offer.shipping_fee), pickupExpiresAt: offer.pickup_deadline ? new Date(offer.pickup_deadline) : null }).where(eq(orders.id, o.id))
      await commerceEvent(tx, o.id, actor, 'ORDER_OFFERED', 'Toko mengirim penawaran pemenuhan; tinjau lalu setujui sebelum membayar.', { offer })
      break
    }
    case 'accept': {
      requireState(Number.isSafeInteger(body.offer_version) && body.offer_version === o.offerVersion && o.offer, 'Versi penawaran berubah; tinjau penawaran terbaru.')
      requireState(!o.offer.pickup_deadline || new Date(o.offer.pickup_deadline) > now, 'Batas pengambilan sudah lewat; minta toko memperbarui penawaran.')
      if (o.paymentMethod === 'QRIS') {
        const settings = await readStoreSettings(tx)
        if (!settings.qris_image_url || !settings.qris_merchant_name) throw new OrderError('QRIS_UNAVAILABLE', 'Pembayaran QRIS belum dikonfigurasi toko; jangan membayar sebelum layanan tersedia.')
      }
      const paymentExpiry = o.paymentMethod === 'QRIS' ? new Date(now.getTime() + Number(useRuntimeConfig().orderTtlMinutes ?? 120) * 60_000) : null
      await tx.update(orders).set({ status: 'ACCEPTED', acceptedAt: now, paymentExpiresAt: paymentExpiry, expiresAt: paymentExpiry ?? o.pickupExpiresAt }).where(eq(orders.id, o.id))
      await commerceEvent(tx, o.id, actor, 'ORDER_ACCEPTED', 'Pembeli menyetujui penawaran pemenuhan.', { offer_version: o.offerVersion })
      break
    }
    case 'payment-proof': {
      if (!proofInput) throw new OrderError('PAYMENT_PROOF_REQUIRED', 'Bukti pembayaran wajib.')
      await validatePaymentProof(proofInput)
      const key = commerceText(body.idempotency_key, 'Idempotency key', 64)
      await tx.insert(orderPaymentProofs).values({ orderId: o.id, revision: (proof?.revision ?? 0) + 1, requestKey: key, digest: createHash('sha256').update(proofInput.data).digest('hex'), mime: proofInput.mime, size: proofInput.data.length, data: proofInput.data })
      await tx.update(orders).set({ paymentReview: 'PENDING', paymentReviewNote: null, reviewDueAt: new Date(now.getTime() + 24 * 60 * 60_000), moneyReviewRequired: true, expiresAt: null }).where(eq(orders.id, o.id))
      if (o.status === 'CANCELLED' && !issues.some(i => i.kind === 'PAYMENT')) await tx.insert(orderIssues).values({ orderId: o.id, kind: 'PAYMENT', message: 'Pembeli mengirim bukti pembayaran terlambat setelah pembatalan. Toko perlu memeriksa dana; pesanan tidak dibuka ulang.' })
      await commerceEvent(tx, o.id, actor, 'PROOF_SUBMITTED', 'Bukti pembayaran diterima untuk diperiksa toko.', { revision: (proof?.revision ?? 0) + 1 }, false)
      break
    }
    case 'pay': {
      const amount = commerceMoney(body.received_amount, 'Dana diterima')
      requireState(amount === Number(o.totalAmount), 'Dana diterima tidak sesuai total tagihan; catat masalah pembayaran untuk penyelesaian manual.')
      if (o.paymentMethod === 'QRIS') {
        if (proof) requireState(body.proof_id === proof.id && ['PENDING', 'REJECTED'].includes(proof.reviewStatus), 'Bukti yang ditampilkan sudah berubah; buka revisi terbaru.')
        else requireState(o.legacyReview && commerceText(body.reference, 'Referensi pemeriksaan dana', 500), 'Bukti QRIS wajib tersedia.')
      }
      else commerceText(body.reference, 'Referensi pemeriksaan dana', 500, o.status !== 'ACCEPTED')
      if (proof && o.paymentMethod === 'QRIS') await tx.update(orderPaymentProofs).set({ reviewStatus: 'VERIFIED', reviewedAt: now, reviewNote: null }).where(eq(orderPaymentProofs.id, proof.id))
      await tx.update(orders).set({ paymentStatus: 'PAID', paidAt: o.paidAt ?? now, paymentReview: o.paymentMethod === 'QRIS' ? 'VERIFIED' : o.paymentReview, paymentReviewNote: null, moneyReviewRequired: false, reviewDueAt: null, expiresAt: null, ...(o.status === 'CANCELLED' ? { refundStatus: 'REQUIRED', refundAmount: o.totalAmount, refundReason: 'Dana diterima pada pesanan yang sudah dibatalkan.' } : {}) }).where(eq(orders.id, o.id))
      await commerceEvent(tx, o.id, actor, 'ORDER_PAID', 'Toko mengonfirmasi dana pembayaran telah diterima.', { amount, payment_method: o.paymentMethod, proof_id: proof?.id ?? null, reference: commerceText(body.reference, 'Referensi pemeriksaan dana', 500, false) })
      if (o.status === 'CANCELLED') await commerceEvent(tx, o.id, actor, 'REFUND_REQUIRED', 'Dana pada pesanan batal perlu dikembalikan.', { amount })
      break
    }
    case 'reject-proof': {
      requireState(proof && proof.id === body.proof_id && proof.reviewStatus === 'PENDING', 'Bukti yang ditampilkan sudah berubah atau tidak menunggu pemeriksaan.')
      const reason = commerceText(body.reason, 'Alasan penolakan')
      await tx.update(orderPaymentProofs).set({ reviewStatus: 'REJECTED', reviewNote: reason, reviewedAt: now }).where(eq(orderPaymentProofs.id, proof.id))
      await tx.update(orders).set({ paymentReview: 'REJECTED', paymentReviewNote: reason, moneyReviewRequired: true, expiresAt: null }).where(eq(orders.id, o.id))
      await commerceEvent(tx, o.id, actor, 'PROOF_REJECTED', `Bukti pembayaran perlu diperbaiki: ${reason}`, { proof_id: proof.id, revision: proof.revision, reason })
      break
    }
    case 'cancel': await cancelReservedOrder(tx, o, actor, commerceText(body.reason, 'Alasan pembatalan')); break
    case 'prepare':
      await tx.update(orders).set({ fulfillmentStatus: 'PREPARING', preparingAt: now }).where(eq(orders.id, o.id))
      await commerceEvent(tx, o.id, actor, 'ORDER_PREPARING', 'Toko sedang menyiapkan seluruh barang pesanan.', {}, false)
      break
    case 'ready':
      await tx.update(orders).set({ fulfillmentStatus: 'READY', readyAt: now }).where(eq(orders.id, o.id))
      await commerceEvent(tx, o.id, actor, 'ORDER_READY', deliveryOrder(o) ? 'Seluruh barang siap diserahkan ke kurir.' : 'Seluruh barang siap diambil di toko.')
      break
    case 'ship': {
      const courier = commerceText(body.courier, 'Kurir', 200)
      const reference = commerceText(body.reference, 'Referensi pemesanan/resi', 500)
      await tx.update(orders).set({ fulfillmentStatus: 'SHIPPING', shippedAt: now, fulfillment: { ...(o.fulfillment as Record<string, unknown>), courier, reference } }).where(eq(orders.id, o.id))
      await commerceEvent(tx, o.id, actor, 'ORDER_SHIPPED', 'Seluruh barang telah diserahkan ke kurir.', { courier, reference })
      break
    }
    case 'courier-delivered': {
      const source = commerceText(body.source, 'Sumber laporan', 200)
      const note = commerceText(body.note, 'Catatan laporan')
      await tx.update(orders).set({ fulfillmentStatus: 'DELIVERED', deliveredAt: now }).where(eq(orders.id, o.id))
      await commerceEvent(tx, o.id, actor, 'COURIER_DELIVERED', 'Toko mencatat laporan kurir telah mengantar; belum merupakan konfirmasi penerimaan pembeli.', { source, note })
      break
    }
    case 'receipt': case 'receive': case 'pickup': {
      requireState(body.all_received === true, 'Konfirmasi bahwa seluruh produk diterima wajib.')
      const source = actor.kind === 'BUYER' ? 'BUYER_APP' : commerceText(body.source, 'Sumber konfirmasi', 200)
      const note = actor.kind === 'BUYER' ? 'Pembeli mengonfirmasi seluruh barang melalui aplikasi.' : commerceText(body.note, 'Catatan konfirmasi')
      const pickup = action === 'pickup'
      await tx.update(orders).set({ fulfillmentStatus: pickup ? 'PICKED_UP' : 'RECEIVED', ...(pickup ? { pickedUpAt: now } : { receivedAt: now }), confirmationSource: source }).where(eq(orders.id, o.id))
      await commerceEvent(tx, o.id, actor, pickup ? 'ORDER_PICKED_UP' : 'ORDER_RECEIVED', pickup ? 'Kasir mencatat serah terima lengkap di toko.' : actor.kind === 'BUYER' ? 'Pembeli mengonfirmasi seluruh barang diterima melalui aplikasi.' : 'Toko mencatat konfirmasi nyata penerimaan pembeli di luar aplikasi.', { source, note })
      await completeIfEligible(tx, o.id, actor)
      break
    }
    default: throw new OrderError('NOT_FOUND', 'Tindakan pesanan tidak ditemukan.')
  }
}
