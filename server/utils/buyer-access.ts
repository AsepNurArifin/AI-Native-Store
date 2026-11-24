import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { and, eq, gt, isNull, sql } from 'drizzle-orm'
import { deleteCookie, getCookie, getHeader, getRequestIP, setCookie, setResponseHeaders, type H3Event } from 'h3'
import { buyers, buyerChallenges, buyerRateLimits, buyerSessions, orderAccessGrants, orderAccessTokens, orders } from '../database/schema'
import { getDb, type DbLike } from './db'
import { normalizeEmail, isValidEmail } from './auth'
import { apiError, isUuid } from './errors'
import { isProduction, serverConfig } from './config'
import { sendMail } from './mail'

const SESSION_COOKIE = 'shaf_buyer_sid'
const CSRF_COOKIE = 'shaf_buyer_csrf'
const SESSION_MS = 7 * 24 * 60 * 60_000
const LINK_MS = 30 * 24 * 60 * 60_000
const OTP_MS = 10 * 60_000
const tokenPattern = /^[A-Za-z0-9_-]{43}$/
const opaqueToken = () => randomBytes(32).toString('base64url')
const hash = (value: string) => createHash('sha256').update(value).digest('hex')

function hmac(value: string): string {
  const secret = serverConfig().buyerAccessSecret
  if (secret.length < 32 || secret.includes('change-me')) apiError(503, 'ACCESS_UNAVAILABLE', 'Layanan verifikasi email belum siap.')
  return createHmac('sha256', secret).update(value).digest('hex')
}

function equalsHash(a: string, b: string): boolean {
  return /^[a-f0-9]{64}$/.test(a) && /^[a-f0-9]{64}$/.test(b)
    && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
}

export function protectBuyerResponse(event: H3Event): void {
  setResponseHeaders(event, {
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff'
  })
}

/** Prevent driver/provider errors (including query parameters) entering the public response or logs. */
export async function runBuyerAccess<T>(event: H3Event, action: () => Promise<T>): Promise<T> {
  protectBuyerResponse(event)
  try { return await action() }
  catch (cause) {
    const error = cause as { data?: { detail?: { code?: unknown } } }
    if (typeof error?.data?.detail?.code === 'string') throw cause
    apiError(503, 'ACCESS_UNAVAILABLE', 'Layanan akses pembeli sedang bermasalah. Coba lagi nanti.')
  }
}

/** Use the configured trusted origin, not a Host/Forwarded header supplied by the caller. */
export function assertBuyerOrigin(event: H3Event): void {
  protectBuyerResponse(event)
  let expected: string
  try { expected = new URL(serverConfig().siteUrl).origin }
  catch { apiError(503, 'ACCESS_UNAVAILABLE', 'Layanan akses pembeli belum siap.') }
  const origin = getHeader(event, 'origin')
  const fetchSite = getHeader(event, 'sec-fetch-site')
  if (!origin || origin !== expected || (fetchSite && fetchSite !== 'same-origin')) {
    apiError(403, 'INVALID_ORIGIN', 'Permintaan harus berasal dari situs toko.')
  }
}

function cookieOptions(expiresAt: Date, httpOnly: boolean) {
  const cfg = serverConfig()
  return { httpOnly, secure: isProduction(cfg) || cfg.siteUrl.startsWith('https:'), sameSite: 'lax' as const, path: '/', expires: expiresAt }
}

function putSessionCookies(event: H3Event, token: string, csrf: string, expiresAt: Date): void {
  setCookie(event, SESSION_COOKIE, token, cookieOptions(expiresAt, true))
  setCookie(event, CSRF_COOKIE, csrf, cookieOptions(expiresAt, false))
}

function clearSessionCookies(event: H3Event): void {
  deleteCookie(event, SESSION_COOKIE, cookieOptions(new Date(0), true))
  deleteCookie(event, CSRF_COOKIE, cookieOptions(new Date(0), false))
}

function ipKey(event: H3Event): string {
  // Forwarded headers are accepted only with an explicit trusted-proxy deployment setting.
  const ip = getRequestIP(event, { xForwardedFor: serverConfig().buyerTrustProxy }) || 'unknown'
  return hmac(`ip:${ip}`)
}

/** Atomic DB bucket: all instances share the same fixed-window allowance. */
async function allowance(db: DbLike, key: string, maximum: number, windowMs: number, now: Date): Promise<boolean> {
  const threshold = new Date(now.getTime() - windowMs).toISOString()
  const current = now.toISOString()
  const [bucket] = await db.insert(buyerRateLimits).values({ key, count: 1, windowStart: now })
    .onConflictDoUpdate({
      target: buyerRateLimits.key,
      set: {
        windowStart: sql`CASE WHEN ${buyerRateLimits.windowStart} <= ${threshold}::timestamptz THEN ${current}::timestamptz ELSE ${buyerRateLimits.windowStart} END`,
        count: sql`CASE WHEN ${buyerRateLimits.windowStart} <= ${threshold}::timestamptz THEN 1 ELSE ${buyerRateLimits.count} + 1 END`
      },
      setWhere: sql`${buyerRateLimits.windowStart} <= ${threshold}::timestamptz OR ${buyerRateLimits.count} < ${maximum}`
    }).returning({ count: buyerRateLimits.count })
  return Boolean(bucket)
}

export async function getBuyer(event: H3Event): Promise<{ id: string, email: string, csrfToken?: string } | null> {
  protectBuyerResponse(event)
  const token = getCookie(event, SESSION_COOKIE)
  if (!token || !tokenPattern.test(token)) return null
  const [row] = await getDb().select({ id: buyers.id, email: buyers.email, csrfHash: buyerSessions.csrfHash })
    .from(buyerSessions).innerJoin(buyers, eq(buyers.id, buyerSessions.buyerId))
    .where(and(eq(buyerSessions.tokenHash, hash(token)), gt(buyerSessions.expiresAt, new Date()))).limit(1)
  if (!row) return null
  const csrf = getCookie(event, CSRF_COOKIE)
  return { id: row.id, email: row.email, ...(csrf && tokenPattern.test(csrf) && equalsHash(hash(csrf), row.csrfHash) ? { csrfToken: csrf } : {}) }
}

export async function assertBuyerMutation(event: H3Event): Promise<void> {
  assertBuyerOrigin(event)
  const buyer = await getBuyer(event)
  if (!buyer) apiError(401, 'BUYER_AUTH_REQUIRED', 'Verifikasi email untuk melanjutkan.')
  const csrf = getHeader(event, 'x-csrf-token')
  if (!buyer.csrfToken || !csrf || !tokenPattern.test(csrf) || !equalsHash(hash(csrf), hash(buyer.csrfToken))) {
    apiError(403, 'INVALID_CSRF', 'Sesi keamanan berubah. Muat ulang halaman lalu coba lagi.')
  }
}

export async function requireBuyer(event: H3Event, mutating = false): Promise<{ id: string, email: string }> {
  if (mutating) await assertBuyerMutation(event)
  const buyer = await getBuyer(event)
  if (!buyer) apiError(401, 'BUYER_AUTH_REQUIRED', 'Verifikasi email untuk melanjutkan.')
  return { id: buyer.id, email: buyer.email }
}

export async function buyerSession(event: H3Event): Promise<{ authenticated: boolean, email?: string, csrf_token?: string }> {
  const buyer = await getBuyer(event)
  if (!buyer) {
    clearSessionCookies(event)
    return { authenticated: false }
  }
  if (buyer.csrfToken) return { authenticated: true, email: buyer.email, csrf_token: buyer.csrfToken }
  // Recover a lost readable CSRF cookie only by rotating both secrets atomically.
  const origin = getHeader(event, 'origin')
  const fetchSite = getHeader(event, 'sec-fetch-site')
  if ((origin && origin !== new URL(serverConfig().siteUrl).origin) || (fetchSite && fetchSite !== 'same-origin')) {
    apiError(403, 'INVALID_ORIGIN', 'Permintaan harus berasal dari situs toko.')
  }
  const old = getCookie(event, SESSION_COOKIE)!
  const token = opaqueToken()
  const csrf = opaqueToken()
  const [session] = await getDb().update(buyerSessions).set({ tokenHash: hash(token), csrfHash: hash(csrf) })
    .where(and(eq(buyerSessions.tokenHash, hash(old)), gt(buyerSessions.expiresAt, new Date())))
    .returning({ expiresAt: buyerSessions.expiresAt })
  if (!session) {
    clearSessionCookies(event)
    return { authenticated: false }
  }
  putSessionCookies(event, token, csrf, session.expiresAt)
  return { authenticated: true, email: buyer.email, csrf_token: csrf }
}

export async function requestBuyerCode(event: H3Event, input: unknown) {
  assertBuyerOrigin(event)
  const email = typeof input === 'string' ? normalizeEmail(input) : ''
  if (!isValidEmail(email)) apiError(422, 'INVALID_EMAIL', 'Masukkan alamat email yang valid.')
  const emailKey = hmac(`email:${email}`)
  const ip = ipKey(event)
  const now = new Date()
  const challengeId = randomUUID()
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  const expiresAt = new Date(now.getTime() + OTP_MS)
  const allowed = await getDb().transaction(async tx => {
    // Stable lock ordering prevents concurrent requests consuming two sends for an address.
    const resend = await allowance(tx, `otp:resend:${emailKey}`, 1, 60_000, now)
    const emailLimit = await allowance(tx, `otp:email:${emailKey}`, 6, 60 * 60_000, now)
    const ipLimit = await allowance(tx, `otp:ip:${ip}`, 30, 60 * 60_000, now)
    if (!resend || !emailLimit || !ipLimit) return false
    await tx.update(buyerChallenges).set({ consumedAt: now }).where(and(eq(buyerChallenges.email, email), isNull(buyerChallenges.consumedAt)))
    await tx.insert(buyerChallenges).values({ id: challengeId, email, codeHash: hmac(`otp:${challengeId}:${code}`), attempts: 0, expiresAt })
    return true
  })
  if (!allowed) {
    setResponseHeaders(event, { 'Retry-After': '60' })
    apiError(429, 'RATE_LIMITED', 'Terlalu banyak permintaan kode. Tunggu sebelum mencoba lagi.')
  }
  try {
    await sendMail({
      to: email,
      subject: 'Kode verifikasi email Shaf Store',
      text: `Kode verifikasi Anda: ${code}\n\nBerlaku 10 menit dan hanya dapat digunakan sekali. Jangan berikan kode kepada siapa pun.\n\nJika Anda tidak meminta kode ini, abaikan email ini.`,
      idempotencyKey: `buyer-otp/${challengeId}`
    })
  }
  catch { apiError(503, 'EMAIL_SEND_FAILED', 'Kode gagal dikirim. Layanan email belum siap atau sedang bermasalah. Coba lagi nanti.') }
  const [sent] = await getDb().update(buyerChallenges).set({ sentAt: new Date() })
    .where(and(eq(buyerChallenges.id, challengeId), isNull(buyerChallenges.consumedAt), gt(buyerChallenges.expiresAt, new Date())))
    .returning({ id: buyerChallenges.id })
  if (!sent) apiError(409, 'CODE_REPLACED', 'Kode telah diganti atau kedaluwarsa. Minta kode baru.')
  // Account/order existence is deliberately never queried by the request endpoint.
  return { challenge_id: challengeId, expires_at: expiresAt.toISOString(), resend_after: new Date(now.getTime() + 60_000).toISOString() }
}

export async function verifyBuyerCode(event: H3Event, challengeId: unknown, code: unknown) {
  assertBuyerOrigin(event)
  if (!isUuid(challengeId) || typeof code !== 'string' || !/^\d{6}$/.test(code)) {
    apiError(401, 'INVALID_CODE', 'Kode tidak valid atau sudah kedaluwarsa. Minta kode baru bila diperlukan.')
  }
  const now = new Date()
  const ip = ipKey(event)
  const token = opaqueToken()
  const csrf = opaqueToken()
  const expiresAt = new Date(now.getTime() + SESSION_MS)
  const result = await getDb().transaction(async tx => {
    if (!await allowance(tx, `otp:verify:${ip}`, 30, 15 * 60_000, now)) return { limited: true as const }
    const [challenge] = await tx.select().from(buyerChallenges).where(eq(buyerChallenges.id, challengeId as string)).for('update').limit(1)
    const verifiedAt = new Date()
    if (!challenge || !challenge.sentAt || challenge.consumedAt || challenge.expiresAt <= verifiedAt || challenge.attempts >= 5) return null
    const valid = equalsHash(challenge.codeHash, hmac(`otp:${challenge.id}:${code}`))
    // Wrong attempts must commit, not roll back with the later HTTP error.
    await tx.update(buyerChallenges).set({ attempts: challenge.attempts + 1, ...(valid || challenge.attempts + 1 >= 5 ? { consumedAt: verifiedAt } : {}) })
      .where(eq(buyerChallenges.id, challenge.id))
    if (!valid) return null
    const [buyer] = await tx.insert(buyers).values({ email: challenge.email, verifiedAt: now })
      .onConflictDoUpdate({ target: buyers.email, set: { verifiedAt: now } }).returning({ id: buyers.id, email: buyers.email })
    if (!buyer) throw new Error('Unable to create buyer session')
    const oldToken = getCookie(event, SESSION_COOKIE)
    if (oldToken && tokenPattern.test(oldToken)) await tx.delete(buyerSessions).where(eq(buyerSessions.tokenHash, hash(oldToken)))
    await tx.insert(buyerSessions).values({ buyerId: buyer.id, tokenHash: hash(token), csrfHash: hash(csrf), expiresAt })
    return buyer
  })
  if (result && 'limited' in result) apiError(429, 'RATE_LIMITED', 'Terlalu banyak percobaan. Coba lagi nanti.')
  if (!result) apiError(401, 'INVALID_CODE', 'Kode tidak valid atau sudah kedaluwarsa. Minta kode baru bila diperlukan.')
  putSessionCookies(event, token, csrf, expiresAt)
  return { authenticated: true as const, email: result.email, csrf_token: csrf }
}

export async function logoutBuyer(event: H3Event) {
  await assertBuyerMutation(event)
  await getDb().delete(buyerSessions).where(eq(buyerSessions.tokenHash, hash(getCookie(event, SESSION_COOKIE)!)))
  clearSessionCookies(event)
  return { authenticated: false as const }
}

/** Caller authorizes OWNER; BUYER ownership is rechecked under the order lock before rotation. */
export async function issueOrderLink(event: H3Event, db: DbLike, orderId: string, authorizedBuyerId?: string): Promise<{ url: string, expires_at: string }> {
  protectBuyerResponse(event)
  if (!isUuid(orderId)) apiError(404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.')
  const token = opaqueToken()
  const now = new Date()
  const expiresAt = new Date(now.getTime() + LINK_MS)
  await db.transaction(async tx => {
    const [order] = await tx.select({ id: orders.id, buyerId: orders.buyerId }).from(orders).where(eq(orders.id, orderId)).for('update').limit(1)
    if (!order || (authorizedBuyerId !== undefined && order.buyerId !== authorizedBuyerId)) {
      apiError(404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.')
    }
    const [previous] = await tx.select({ version: orderAccessTokens.version }).from(orderAccessTokens)
      .where(eq(orderAccessTokens.orderId, orderId)).orderBy(sql`${orderAccessTokens.version} DESC`).limit(1)
    await tx.update(orderAccessTokens).set({ revokedAt: now }).where(and(eq(orderAccessTokens.orderId, orderId), isNull(orderAccessTokens.revokedAt)))
    await tx.insert(orderAccessTokens).values({ orderId, tokenHash: hash(token), version: (previous?.version || 0) + 1, expiresAt })
  })
  const base = new URL(serverConfig().siteUrl)
  return { url: `${base.origin}/pesanan/${orderId}#token=${token}`, expires_at: expiresAt.toISOString() }
}

export async function grantOrderLink(event: H3Event, orderId: string, db: DbLike = getDb()): Promise<boolean> {
  protectBuyerResponse(event)
  if (!isUuid(orderId)) return false
  const grant = getCookie(event, `shaf_order_grant_${orderId}`)
  if (!grant || !tokenPattern.test(grant)) return false
  const now = new Date()
  const [row] = await db.select({ id: orderAccessGrants.id }).from(orderAccessGrants)
    .innerJoin(orderAccessTokens, eq(orderAccessTokens.id, orderAccessGrants.tokenId))
    .where(and(eq(orderAccessGrants.orderId, orderId), eq(orderAccessTokens.orderId, orderId), eq(orderAccessGrants.tokenHash, hash(grant)),
      gt(orderAccessGrants.expiresAt, now), gt(orderAccessTokens.expiresAt, now), isNull(orderAccessTokens.revokedAt))).limit(1)
  return Boolean(row)
}

export async function createExchange(event: H3Event, token: unknown) {
  assertBuyerOrigin(event)
  if (typeof token !== 'string' || !tokenPattern.test(token)) apiError(404, 'ACCESS_NOT_FOUND', 'Tautan tidak valid atau sudah dicabut.')
  const now = new Date()
  const allowed = await allowance(getDb(), `link:exchange:${ipKey(event)}`, 60, 60 * 60_000, now)
  if (!allowed) apiError(429, 'RATE_LIMITED', 'Terlalu banyak permintaan. Coba lagi nanti.')
  const grant = opaqueToken()
  const result = await getDb().transaction(async tx => {
    const [access] = await tx.select().from(orderAccessTokens).where(and(eq(orderAccessTokens.tokenHash, hash(token)),
      gt(orderAccessTokens.expiresAt, now), isNull(orderAccessTokens.revokedAt))).for('update').limit(1)
    if (!access) return null
    const expiresAt = new Date(Math.min(access.expiresAt.getTime(), now.getTime() + SESSION_MS))
    await tx.insert(orderAccessGrants).values({ orderId: access.orderId, tokenId: access.id, tokenHash: hash(grant), expiresAt })
    return { order_id: access.orderId, expires_at: expiresAt.toISOString(), expiresAt }
  })
  if (!result) apiError(404, 'ACCESS_NOT_FOUND', 'Tautan tidak valid atau sudah dicabut.')
  setCookie(event, `shaf_order_grant_${result.order_id}`, grant, cookieOptions(result.expiresAt, true))
  return { order_id: result.order_id, expires_at: result.expires_at }
}
