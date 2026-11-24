import { and, eq, inArray, ne } from 'drizzle-orm'
import { auditLogs, orderEvents, orderNotifications, orders } from '../database/schema'
import type { CommerceActor } from '../../shared/commerce'
import type { DbLike } from './db'
import { sendMail } from './mail'

/** Persist timeline/outbox with the business write. Delivery happens after commit. */
export async function commerceEvent(db: DbLike, orderId: string, actor: CommerceActor, type: string, message: string, detail: Record<string, unknown> = {}, notify = true) {
  const [event] = await db.insert(orderEvents).values({ orderId, actor: actor.kind, type, message, detail }).returning()
  await db.insert(auditLogs).values({ event: type, actorType: actor.kind === 'OWNER' ? 'USER' : actor.kind === 'BUYER' ? 'CUSTOMER' : 'SYSTEM', actorId: actor.kind === 'OWNER' ? actor.id : null, detail: { order_id: orderId, actor_id: actor.kind === 'BUYER' ? actor.id : undefined, ...detail } })
  if (notify && event) {
    const [order] = await db.select({ email: orders.buyerEmail }).from(orders).where(eq(orders.id, orderId)).limit(1)
    if (order?.email) {
      const base = String(useRuntimeConfig().public.siteUrl).replace(/\/$/, '')
      const summary = ({ ORDER_CREATED: 'Pesanan Anda tercatat dan menunggu penawaran toko.', ORDER_OFFERED: 'Toko mengirim rincian penawaran untuk ditinjau.', ORDER_ACCEPTED: 'Kesepakatan pesanan Anda telah diterima.', PROOF_REJECTED: 'Bukti pembayaran perlu diperbaiki; lihat alasan di halaman pesanan.', ORDER_PAID: 'Toko mengonfirmasi dana pembayaran telah diterima.', ORDER_READY: 'Barang pesanan siap untuk tahap penyerahan.', ORDER_SHIPPED: 'Barang pesanan telah diserahkan ke kurir.', COURIER_DELIVERED: 'Toko mencatat laporan kurir; konfirmasi penerimaan di halaman pesanan.', ORDER_RECEIVED: 'Penerimaan barang telah tercatat.', ORDER_PICKED_UP: 'Serah terima di toko telah tercatat.', ORDER_COMPLETED: 'Pesanan telah selesai.', ISSUE_RESPONSE: 'Toko memberikan tanggapan atas kasus pesanan Anda.', ORDER_CANCELLED: 'Pembatalan pesanan telah tercatat; periksa status dana di halaman pesanan.', RETURN_APPROVED: 'Toko menyetujui penanganan retur seluruh pesanan.', RETURN_RECEIVED: 'Toko menerima barang retur.', RETURN_INSPECTED: 'Toko mencatat hasil pemeriksaan barang retur.', ORDER_RETURNED: 'Penanganan retur telah dituntaskan.', REFUND_REQUIRED: 'Pengembalian dana memerlukan tindak lanjut toko.', REFUND_COMPLETED: 'Toko mencatat pengembalian dana telah dilakukan.', ORDER_RECONCILED: 'Toko telah mencatat hasil pemeriksaan transaksi historis.' } as Record<string, string>)[type] ?? 'Ada pembaruan pada pesanan Anda.'
      await db.insert(orderNotifications).values({ orderId, eventId: event.id, email: order.email, subject: 'Shaf Store: pembaruan pesanan', message: `${summary}\nPesanan ${orderId}\nBuka dengan email terverifikasi Anda: ${base}/pesanan/${orderId}`, status: 'PENDING' })
    }
  }
}

/** Resend's key survives uncertain HTTP outcomes; retries keep this notification ID. */
export async function sendOrderNotifications(db: DbLike, orderIds: string[], notificationId?: string) {
  if (!orderIds.length) return
  const rows = await db.select().from(orderNotifications).where(inArray(orderNotifications.orderId, orderIds))
  for (const row of rows) {
    if (row.status === 'SENT' || (notificationId ? row.id !== notificationId : row.status !== 'PENDING')) continue
    try {
      const result = await sendMail({ to: row.email, subject: row.subject, text: row.message, idempotencyKey: `order-notification-${row.id}` })
      await db.update(orderNotifications).set({ status: 'SENT', sentAt: new Date(), providerId: result.id, error: null }).where(and(eq(orderNotifications.id, row.id), ne(orderNotifications.status, 'SENT')))
    }
    catch {
      try {
        await db.update(orderNotifications).set({ status: 'FAILED', error: 'Layanan email belum berhasil menerima notifikasi.' }).where(and(eq(orderNotifications.id, row.id), ne(orderNotifications.status, 'SENT')))
      }
      catch {
        // The committed PENDING outbox remains retryable if DB delivery logging fails.
      }
    }
  }
}
