export type OrderStatus = 'REQUESTED' | 'OFFERED' | 'ACCEPTED' | 'REVIEW' | 'COMPLETED' | 'CANCELLED' | 'RETURNED'
export type FulfillmentStatus = 'NOT_READY' | 'PREPARING' | 'READY' | 'SHIPPING' | 'DELIVERED' | 'RECEIVED' | 'PICKED_UP'
export interface CommerceOffer {
  shipping_fee: number
  courier: string
  fulfillment_window: string
  pickup_deadline: string | null
  notes: string
  version: number
}
export interface CommerceActor { kind: 'OWNER' | 'BUYER' | 'SYSTEM', id: string, email?: string }
export interface CommerceProof {
  id: string
  revision: number
  mime: string
  size: number
  submitted_at: string
  review_status: 'PENDING' | 'REJECTED' | 'VERIFIED'
  review_note: string | null
  reviewed_at: string | null
}
export interface CommerceIssue {
  id: string
  kind: string
  message: string
  status: 'OPEN' | 'CLOSED'
  response: string | null
  resolution: string | null
  created_at: string
  updated_at: string
  closed_at: string | null
}
export interface CommerceEvent {
  id: string
  type: string
  actor: 'OWNER' | 'BUYER' | 'SYSTEM'
  message: string
  detail: Record<string, unknown>
  created_at: string
}
export interface CommerceNotification {
  id: string
  status: 'PENDING' | 'SENT' | 'FAILED'
  subject: string
  created_at: string
  sent_at: string | null
  error?: string | null
}
export interface CommerceFulfillment {
  method: 'PICKUP' | 'DELIVERY'
  recipient?: string
  phone?: string
  address?: string
  notes?: string
}
export interface CommerceItem {
  id: string
  product_id: string
  name: string
  quantity: number
  price_at_order: number
  line_total: number
  product_snapshot: Record<string, unknown>
  snapshot_source: 'ORIGINAL' | 'MIGRATED'
}
export interface CommerceOrder {
  id: string
  customer_id: string
  status: OrderStatus
  buyer: { name: string, contact: string | null, phone: string | null, email: string | null }
  payment_status: 'UNPAID' | 'PAID'
  payment_method: 'CASH' | 'QRIS' | null
  payment_review: 'PENDING' | 'VERIFIED' | 'REJECTED' | null
  payment_review_note: string | null
  payment_proof: CommerceProof | null
  proofs: CommerceProof[]
  product_amount: number
  shipping_fee: number
  total_amount: number
  fulfillment: CommerceFulfillment | null
  fulfillment_status: FulfillmentStatus
  offer_version: number
  offer: CommerceOffer | null
  offered_at: string | null
  accepted_at: string | null
  preparing_at: string | null
  ready_at: string | null
  shipped_at: string | null
  delivered_at: string | null
  received_at: string | null
  picked_up_at: string | null
  confirmation_source: string | null
  paid_at: string | null
  expires_at: string | null
  reservation_expires_at: string | null
  payment_expires_at: string | null
  pickup_expires_at: string | null
  review_due_at: string | null
  cancellation_reason: string | null
  refund_status: 'NONE' | 'REQUIRED' | 'COMPLETED' | 'RECONCILE'
  refund_amount: number | null
  refund_reference: string | null
  refund_method: string | null
  refund_reason: string | null
  refunded_at: string | null
  return_status: 'NONE' | 'APPROVED' | 'RECEIVED' | 'INSPECTED' | 'COMPLETED'
  return_detail: Record<string, unknown>
  legacy_review: boolean
  money_review_required: boolean
  conversation_id: string | null
  channel_origin: string
  promotion_snapshot: Record<string, unknown> | null
  created_at: string
  completed_at: string | null
  cancelled_at: string | null
  items: CommerceItem[]
  issues: CommerceIssue[]
  events: CommerceEvent[]
  notifications: CommerceNotification[]
  actions: string[]
  access: 'OWNER' | 'BUYER' | 'LINK'
}

export const orderStatusLabels: Record<OrderStatus, string> = {
  REQUESTED: 'Menunggu penawaran toko', OFFERED: 'Menunggu persetujuan pembeli', ACCEPTED: 'Disepakati',
  REVIEW: 'Perlu rekonsiliasi', COMPLETED: 'Selesai', CANCELLED: 'Dibatalkan', RETURNED: 'Diretur'
}
export const fulfillmentStatusLabels: Record<FulfillmentStatus, string> = {
  NOT_READY: 'Belum disiapkan', PREPARING: 'Sedang disiapkan', READY: 'Siap diserahkan', SHIPPING: 'Dalam pengiriman',
  DELIVERED: 'Kurir melaporkan diantar', RECEIVED: 'Penerimaan dikonfirmasi', PICKED_UP: 'Diserahkan di toko'
}
export function commerceStage(order: Pick<CommerceOrder, 'status' | 'payment_status' | 'payment_review' | 'fulfillment_status'>): string {
  if (order.status !== 'ACCEPTED') return orderStatusLabels[order.status]
  if (order.payment_review === 'PENDING') return 'Pembayaran sedang diperiksa'
  if (order.payment_review === 'REJECTED') return 'Bukti pembayaran perlu diperbaiki'
  if (order.fulfillment_status !== 'NOT_READY') return fulfillmentStatusLabels[order.fulfillment_status]
  return order.payment_status === 'PAID' ? 'Lunas, menunggu persiapan' : 'Disepakati, menunggu pembayaran/persiapan'
}
