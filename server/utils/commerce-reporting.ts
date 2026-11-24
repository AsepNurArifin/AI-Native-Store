import { and, eq, gte, lte, sql } from 'drizzle-orm'
import { orderItems, orders } from '../database/schema'
import type { Db } from './db'
import { num } from './business'
import { round2 } from '../../shared/utils/pricing'

/** Penjualan produk tidak menyamakan reservasi, dana masuk, atau refund dengan pendapatan. */
export function productSalesWhere(from: Date, to: Date) {
  return and(
    gte(orders.createdAt, from), lte(orders.createdAt, to),
    eq(orders.paymentStatus, 'PAID'),
    sql`${orders.status} IN ('ACCEPTED', 'COMPLETED') AND ${orders.refundStatus} = 'NONE'`
  )
}

export const MONEY_BASIS = 'Penjualan produk: deal lunas ACCEPTED/COMPLETED tanpa refund, berdasarkan tanggal order dibuat, tidak termasuk ongkir. Dana masuk: seluruh PAID berdasarkan paid_at, termasuk order batal/retur. Refund selesai: berdasarkan refunded_at. Dana/refund tanpa tanggal ditampilkan terpisah, tidak diberi tanggal buatan. Kewajiban refund, saldo tanpa tanggal, dan jumlah perlu rekonsiliasi: saldo saat ini dari seluruh umur order, bukan hanya periode terpilih. Tabel produk dapat dibatasi top; total tidak dibatasi.'

function moneySelection(from: Date, to: Date) {
  const productSale = productSalesWhere(from, to)!
  const paidInPeriod = sql`${orders.paymentStatus} = 'PAID' AND ${orders.paidAt} >= ${from.toISOString()}::timestamptz AND ${orders.paidAt} <= ${to.toISOString()}::timestamptz`
  const refundedInPeriod = sql`${orders.refundStatus} = 'COMPLETED' AND ${orders.refundedAt} >= ${from.toISOString()}::timestamptz AND ${orders.refundedAt} <= ${to.toISOString()}::timestamptz`
  return {
    product_sales: sql`COALESCE(SUM(${orders.productAmount}) FILTER (WHERE ${productSale}), 0)`,
    units: sql`COALESCE(SUM((SELECT COALESCE(SUM(${orderItems.quantity}), 0) FROM ${orderItems} WHERE ${orderItems.orderId} = ${orders.id})) FILTER (WHERE ${productSale}), 0)`,
    received_funds: sql`COALESCE(SUM(${orders.totalAmount}) FILTER (WHERE ${paidInPeriod}), 0)`,
    refunded_amount: sql`COALESCE(SUM(${orders.refundAmount}) FILTER (WHERE ${refundedInPeriod}), 0)`,
    pending_refund_liability: sql`COALESCE(SUM(COALESCE(${orders.refundAmount}, ${orders.totalAmount})) FILTER (WHERE ${orders.paymentStatus} = 'PAID' AND ${orders.refundStatus} = 'REQUIRED'), 0)`,
    unallocated_received_funds: sql`COALESCE(SUM(${orders.totalAmount}) FILTER (WHERE ${orders.paymentStatus} = 'PAID' AND ${orders.paidAt} IS NULL), 0)`,
    unallocated_refunded_amount: sql`COALESCE(SUM(${orders.refundAmount}) FILTER (WHERE ${orders.refundStatus} = 'COMPLETED' AND ${orders.refundedAt} IS NULL), 0)`,
    reconciliation_orders: sql`COUNT(*) FILTER (WHERE ${orders.refundStatus} = 'RECONCILE' OR ${orders.moneyReviewRequired} = true OR (${orders.paymentStatus} = 'PAID' AND ${orders.paidAt} IS NULL) OR (${orders.refundStatus} = 'COMPLETED' AND (${orders.refundedAt} IS NULL OR ${orders.refundAmount} IS NULL)))`
  }
}

interface MoneyRow {
  units: unknown
  product_sales: unknown
  received_funds: unknown
  refunded_amount: unknown
  pending_refund_liability: unknown
  unallocated_received_funds: unknown
  unallocated_refunded_amount: unknown
  reconciliation_orders: unknown
}

export interface CommerceMoneyTotals {
  units: number
  product_sales: number
  received_funds: number
  refunded_amount: number
  pending_refund_liability: number
  unallocated_received_funds: number
  unallocated_refunded_amount: number
  reconciliation_orders: number
}

function normalizeMoney(row?: MoneyRow): CommerceMoneyTotals {
  return {
    units: num(row?.units),
    product_sales: round2(num(row?.product_sales)),
    received_funds: round2(num(row?.received_funds)),
    refunded_amount: round2(num(row?.refunded_amount)),
    pending_refund_liability: round2(num(row?.pending_refund_liability)),
    unallocated_received_funds: round2(num(row?.unallocated_received_funds)),
    unallocated_refunded_amount: round2(num(row?.unallocated_refunded_amount)),
    reconciliation_orders: num(row?.reconciliation_orders)
  }
}

export async function commerceMoneyTotals(db: Db, from: Date, to: Date, customerId?: string): Promise<CommerceMoneyTotals> {
  const rows = await db.select(moneySelection(from, to)).from(orders)
    .where(customerId ? eq(orders.customerId, customerId) : undefined)
  return normalizeMoney(rows[0])
}

export async function commerceMoneyByChannel(db: Db, from: Date, to: Date) {
  const rows = await db.select({ channel: orders.channelOrigin, ...moneySelection(from, to) })
    .from(orders).groupBy(orders.channelOrigin)
  return rows.map(row => ({ channel: row.channel, ...normalizeMoney(row) }))
}
