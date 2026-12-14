import { randomUUID } from 'node:crypto'
import { boolean, customType, integer, jsonb, numeric, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core'

// Mirror dari server/database/migrations/*.sql — DDL yang berlaku di DB adalah
// file SQL (FK, CHECK, trigger). Drizzle dipakai untuk query + typing; jangan
// rename kolom tanpa migrasi. Semua default client-side ($defaultFn) seperti
// perilaku aslinya (uuid4 / utcnow di aplikasi).

const uuidPk = () => uuid('id').primaryKey().$defaultFn(() => randomUUID())
const nowColumn = (name: string) => timestamp(name, { withTimezone: true }).notNull().$defaultFn(() => new Date())
const bytea = customType<{ data: Buffer, driverData: Buffer }>({
  dataType: () => 'bytea'
})

export const users = pgTable('users', {
  id: uuidPk(),
  name: varchar('name', { length: 100 }).notNull(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  passwordHash: varchar('password_hash', { length: 255 }).notNull(),
  authVersion: integer('auth_version').notNull().default(0),
  role: varchar('role', { length: 10 }).notNull().default('OWNER'),
  status: varchar('status', { length: 10 }).notNull().default('ACTIVE'),
  createdAt: nowColumn('created_at')
})

export const storeSettings = pgTable('store_settings', {
  id: integer('id').primaryKey().default(1),
  storeName: varchar('store_name', { length: 100 }).notNull().default('SHAF STORE'),
  ownerName: varchar('owner_name', { length: 100 }).notNull().default('Pemilik Toko'),
  qrisMerchantName: varchar('qris_merchant_name', { length: 100 }).notNull().default(''),
  qrisImageUrl: varchar('qris_image_url', { length: 500 }),
  updatedAt: nowColumn('updated_at')
})

export const customers = pgTable('customers', {
  id: uuidPk(),
  channel: varchar('channel', { length: 10 }).notNull(),
  identifier: varchar('identifier', { length: 150 }).notNull(),
  name: varchar('name', { length: 100 }),
  contact: varchar('contact', { length: 100 }),
  registeredAt: nowColumn('registered_at')
}, (t) => [
  uniqueIndex('uq_customer_channel_identifier').on(t.channel, t.identifier)
])

export const products = pgTable('products', {
  id: uuidPk(),
  name: varchar('name', { length: 200 }).notNull(),
  category: varchar('category', { length: 50 }).notNull(),
  specification: jsonb('specification').notNull().default({}),
  price: numeric('price', { precision: 14, scale: 2 }).notNull(),
  status: varchar('status', { length: 10 }).notNull().default('ACTIVE'),
  lowStockThreshold: integer('low_stock_threshold'),
  imageUrls: jsonb('image_urls').$type<string[]>().notNull().default([]),
  createdAt: nowColumn('created_at'),
  updatedAt: nowColumn('updated_at')
})

export const promotions = pgTable('promotions', {
  id: uuidPk(),
  productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
  discountPercentage: numeric('discount_percentage', { precision: 5, scale: 2 }).notNull(),
  startDate: timestamp('start_date', { withTimezone: true }).notNull(),
  endDate: timestamp('end_date', { withTimezone: true }).notNull(),
  status: varchar('status', { length: 12 }).notNull().default('DRAFT'),
  createdAt: nowColumn('created_at')
})

export const inventoryTransactions = pgTable('inventory_transactions', {
  id: uuidPk(),
  productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
  type: varchar('type', { length: 12 }).notNull().default('IN'),
  movement: varchar('movement', { length: 3 }).notNull(),
  referenceType: varchar('reference_type', { length: 12 }).notNull().default('MANUAL'),
  // CHECK (quantity > 0) ditegakkan di SQL (0001_init.sql)
  quantity: integer('quantity').notNull(),
  referenceId: uuid('reference_id'),
  actorId: uuid('actor_id'),
  timestamp: nowColumn('timestamp')
})

export const buyers = pgTable('buyers', {
  id: uuidPk(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  verifiedAt: nowColumn('verified_at')
})

export const buyerSessions = pgTable('buyer_sessions', {
  id: uuidPk(),
  buyerId: uuid('buyer_id').notNull().references(() => buyers.id, { onDelete: 'cascade' }),
  tokenHash: varchar('token_hash', { length: 64 }).notNull().unique(),
  csrfHash: varchar('csrf_hash', { length: 64 }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: nowColumn('created_at')
})

export const buyerChallenges = pgTable('buyer_challenges', {
  id: uuidPk(),
  email: varchar('email', { length: 255 }).notNull(),
  codeHash: varchar('code_hash', { length: 64 }).notNull(),
  attempts: integer('attempts').notNull().default(0),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  createdAt: nowColumn('created_at')
})

export const buyerRateLimits = pgTable('buyer_rate_limits', {
  key: varchar('key', { length: 150 }).primaryKey(),
  windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
  count: integer('count').notNull().default(0)
})

export const orders = pgTable('orders', {
  id: uuidPk(),
  customerId: uuid('customer_id').notNull().references(() => customers.id),
  buyerId: uuid('buyer_id').references(() => buyers.id),
  buyerEmail: varchar('buyer_email', { length: 255 }),
  status: varchar('status', { length: 16 }).notNull().default('REQUESTED'),
  // Pemisahan "order dibuat" vs "sudah dibayar" (migrasi 0004 & 0010).
  // UNPAID -> stok di-reserve s/d expires_at; PAID -> boleh COMPLETED.
  paymentStatus: varchar('payment_status', { length: 12 }).notNull().default('UNPAID'),
  buyerName: varchar('buyer_name', { length: 100 }),
  buyerContact: varchar('buyer_contact', { length: 100 }),
  buyerPhone: varchar('buyer_phone', { length: 30 }),
  paymentMethod: varchar('payment_method', { length: 4 }),
  paymentReview: varchar('payment_review', { length: 8 }),
  paymentReviewNote: text('payment_review_note'),
  // `delivery_status` DIHAPUS oleh migrasi 0010; sumber kebenaran sekarang
  // `fulfillment_status`. API lama tetap mengekspos `delivery_status` sebagai
  // nilai turunan (lihat legacyDeliveryStatus di utils/business.ts).
  fulfillmentStatus: varchar('fulfillment_status', { length: 16 }).notNull().default('NOT_READY'),
  productAmount: numeric('product_amount', { precision: 14, scale: 2 }).notNull().default('0'),
  shippingFee: numeric('shipping_fee', { precision: 14, scale: 2 }).notNull().default('0'),
  offerVersion: integer('offer_version').notNull().default(0),
  offer: jsonb('offer'),
  offeredAt: timestamp('offered_at', { withTimezone: true }),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  preparingAt: timestamp('preparing_at', { withTimezone: true }),
  readyAt: timestamp('ready_at', { withTimezone: true }),
  shippedAt: timestamp('shipped_at', { withTimezone: true }),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  receivedAt: timestamp('received_at', { withTimezone: true }),
  pickedUpAt: timestamp('picked_up_at', { withTimezone: true }),
  confirmationSource: text('confirmation_source'),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  // Deadline pembayaran; lewat ini order auto-CANCELLED dan stok kembali.
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  reservationExpiresAt: timestamp('reservation_expires_at', { withTimezone: true }),
  paymentExpiresAt: timestamp('payment_expires_at', { withTimezone: true }),
  pickupExpiresAt: timestamp('pickup_expires_at', { withTimezone: true }),
  reviewDueAt: timestamp('review_due_at', { withTimezone: true }),
  cancellationReason: text('cancellation_reason'),
  refundStatus: varchar('refund_status', { length: 16 }).notNull().default('NONE'),
  refundAmount: numeric('refund_amount', { precision: 14, scale: 2 }),
  refundReference: text('refund_reference'),
  refundMethod: text('refund_method'),
  refundReason: text('refund_reason'),
  refundedAt: timestamp('refunded_at', { withTimezone: true }),
  returnStatus: varchar('return_status', { length: 16 }).notNull().default('NONE'),
  returnDetail: jsonb('return_detail').notNull().default({}),
  legacyReview: boolean('legacy_review').notNull().default(false),
  moneyReviewRequired: boolean('money_review_required').notNull().default(false),
  conversationId: uuid('conversation_id').references(() => conversations.id),
  channelOrigin: varchar('channel_origin', { length: 10 }).notNull(),
  totalAmount: numeric('total_amount', { precision: 14, scale: 2 }).notNull().default('0'),
  promotionSnapshot: jsonb('promotion_snapshot'),
  fulfillment: jsonb('fulfillment'),
  createdAt: nowColumn('created_at'),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true })
})

export const orderOffers = pgTable('order_offers', {
  id: uuidPk(),
  orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  payload: jsonb('payload').notNull(),
  createdAt: nowColumn('created_at')
})

export const orderIssues = pgTable('order_issues', {
  id: uuidPk(),
  orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  kind: varchar('kind', { length: 24 }).notNull(),
  message: text('message').notNull(),
  status: varchar('status', { length: 12 }).notNull().default('OPEN'),
  response: text('response'),
  resolution: text('resolution'),
  createdAt: nowColumn('created_at'),
  updatedAt: nowColumn('updated_at'),
  closedAt: timestamp('closed_at', { withTimezone: true })
})

export const orderEvents = pgTable('order_events', {
  id: uuidPk(),
  orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  type: varchar('type', { length: 40 }).notNull(),
  actor: varchar('actor', { length: 10 }).notNull(),
  message: text('message').notNull(),
  detail: jsonb('detail').notNull().default({}),
  createdAt: nowColumn('created_at')
})

export const orderNotifications = pgTable('order_notifications', {
  id: uuidPk(),
  orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  eventId: uuid('event_id').references(() => orderEvents.id),
  email: varchar('email', { length: 255 }).notNull(),
  subject: text('subject').notNull(),
  message: text('message').notNull(),
  status: varchar('status', { length: 12 }).notNull().default('PENDING'),
  providerId: text('provider_id'),
  error: text('error'),
  createdAt: nowColumn('created_at'),
  sentAt: timestamp('sent_at', { withTimezone: true })
})

export const orderAccessTokens = pgTable('order_access_tokens', {
  id: uuidPk(),
  orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  tokenHash: varchar('token_hash', { length: 64 }).notNull().unique(),
  version: integer('version').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: nowColumn('created_at')
})

export const orderAccessGrants = pgTable('order_access_grants', {
  id: uuidPk(),
  orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  tokenId: uuid('token_id').notNull().references(() => orderAccessTokens.id, { onDelete: 'cascade' }),
  tokenHash: varchar('token_hash', { length: 64 }).notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: nowColumn('created_at')
})

/** Bukti pembayaran privat; byte gambar tidak pernah masuk proyeksi order API. */
export const orderPaymentProofs = pgTable('order_payment_proofs', {
  id: uuidPk(),
  orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull().default(1),
  requestKey: varchar('request_key', { length: 64 }),
  digest: varchar('digest', { length: 64 }),
  reviewStatus: varchar('review_status', { length: 8 }).notNull().default('PENDING'),
  reviewNote: text('review_note'),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  mime: varchar('mime', { length: 10 }).notNull(),
  size: integer('size').notNull(),
  data: bytea('data').notNull(),
  submittedAt: nowColumn('submitted_at')
})

export const orderItems = pgTable('order_items', {
  id: uuidPk(),
  orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  productId: uuid('product_id').notNull().references(() => products.id),
  productName: text('product_name').notNull(),
  productSnapshot: jsonb('product_snapshot').notNull().default({}),
  snapshotSource: varchar('snapshot_source', { length: 16 }).notNull().default('ORIGINAL'),
  quantity: integer('quantity').notNull(),
  // Harga efektif per unit (net) -> qty x price_at_order == line_total.
  priceAtOrder: numeric('price_at_order', { precision: 14, scale: 2 }).notNull(),
  lineTotal: numeric('line_total', { precision: 14, scale: 2 }).notNull()
})

export const conversations = pgTable('conversations', {
  id: uuidPk(),
  customerId: uuid('customer_id').notNull().references(() => customers.id),
  channel: varchar('channel', { length: 10 }).notNull(),
  startedAt: nowColumn('started_at'),
  lastActivityAt: nowColumn('last_activity_at'),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  outcome: varchar('outcome', { length: 20 })
})

export const conversationMessages = pgTable('conversation_messages', {
  id: uuidPk(),
  conversationId: uuid('conversation_id').notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  sender: varchar('sender', { length: 10 }).notNull(),
  content: text('content').notNull(),
  messageType: varchar('message_type', { length: 12 }).notNull().default('TEXT'),
  rawPayload: jsonb('raw_payload'),
  timestamp: nowColumn('timestamp')
})

export const recommendations = pgTable('recommendations', {
  id: uuidPk(),
  conversationId: uuid('conversation_id').notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  productId: uuid('product_id').notNull().references(() => products.id),
  reason: text('reason').notNull(),
  timestamp: nowColumn('timestamp')
})

export const aiActions = pgTable('ai_actions', {
  id: uuidPk(),
  actionType: varchar('action_type', { length: 30 }).notNull(),
  payload: jsonb('payload').notNull(),
  status: varchar('status', { length: 28 }).notNull().default('DRAFT'),
  requestedBy: uuid('requested_by').notNull().references(() => users.id),
  createdAt: nowColumn('created_at'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  executedAt: timestamp('executed_at', { withTimezone: true }),
  resultTargetId: varchar('result_target_id', { length: 64 }),
  validationFailures: jsonb('validation_failures')
})

export const approvals = pgTable('approvals', {
  id: uuidPk(),
  aiActionId: uuid('ai_action_id').notNull().references(() => aiActions.id, { onDelete: 'cascade' }),
  actorId: uuid('actor_id').notNull().references(() => users.id),
  decision: varchar('decision', { length: 10 }).notNull(),
  note: text('note'),
  timestamp: nowColumn('timestamp')
})

export const auditLogs = pgTable('audit_logs', {
  id: uuidPk(),
  aiActionId: uuid('ai_action_id').references(() => aiActions.id),
  event: varchar('event', { length: 20 }).notNull(),
  actorType: varchar('actor_type', { length: 10 }).notNull(),
  // rujuk users(id) di SQL -> untuk aksi CUSTOMER pakai detail.customer_id, bukan kolom ini
  actorId: uuid('actor_id').references(() => users.id),
  detail: jsonb('detail').notNull().default({}),
  timestamp: nowColumn('timestamp')
})

export const idempotencyKeys = pgTable('idempotency_keys', {
  key: varchar('key', { length: 64 }).primaryKey(),
  orderId: uuid('order_id').references(() => orders.id),
  requestHash: varchar('request_hash', { length: 64 }),
  createdAt: nowColumn('created_at')
})

/** Order Summary (price lock) — TTL 30 menit, berbasis DB agar aman multi-instance. */
export const orderSummaries = pgTable('order_summaries', {
  summaryRef: varchar('summary_ref', { length: 32 }).primaryKey(),
  conversationId: uuid('conversation_id').references(() => conversations.id, { onDelete: 'cascade' }),
  channel: varchar('channel', { length: 10 }).notNull(),
  payload: jsonb('payload').notNull(),
  createdAt: nowColumn('created_at'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull()
})
