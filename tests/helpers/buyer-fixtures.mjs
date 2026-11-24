import assert from 'node:assert/strict'
import { guestClient, orderBody } from './guest-client.mjs'

export async function verifyBuyer(runtime, email = 'buyer@shaf.test', client = guestClient(runtime.origin)) {
  const requested = await client.request('POST', '/buyer/access/request', { email })
  assert.equal(requested.status, 200, requested.text)
  const message = [...runtime.emails].reverse().find(entry => [].concat(entry.to).includes(email))
  assert.ok(message, 'OTP request must produce a real sink email')
  const code = String(message.text || '').match(/\b\d{6}\b/)?.[0]
  assert.ok(code, 'Sink email must contain the code delivered through the provider interface')
  const verified = await client.request('POST', '/buyer/access/verify', { challenge_id: requested.data.challenge_id, code })
  assert.equal(verified.status, 200, verified.text)
  return { client, challenge: requested.data, code, email }
}

export async function ownerClient(runtime) {
  const client = guestClient(runtime.origin)
  const login = await client.request('POST', '/auth/login', { email: 'owner@shaf.test', password: runtime.ownerPassword })
  assert.equal(login.status, 200, login.text)
  const headers = { Authorization: `Bearer ${login.data.access_token}` }
  return {
    client, headers,
    request: (method, path, body, options = {}) => client.request(method, path, body, { ...options, headers: { ...headers, ...options.headers } })
  }
}

export function checkoutBody(id, total, options = {}) {
  const body = orderBody(id, options.quantity || 1)
  body.expected_total = total
  if (options.delivery) {
    body.fulfillment = { method: 'DELIVERY', recipient: 'Penerima Uji', phone: '081234567890', address: 'Jalan Test 1, Bandung', notes: 'Pengujian terpisah' }
    body.payment.method = 'QRIS'
  } else if (options.qris) body.payment.method = 'QRIS'
  return body
}

export async function place(client, body) {
  const response = await client.request('POST', '/orders', body)
  assert.equal(response.status, 200, response.text)
  return response.data
}

export async function agree(owner, buyer, id, shippingFee = 0) {
  const offered = await owner.request('POST', `/orders/${id}/offer`, {
    expected_version: 0, shipping_fee: shippingFee, courier: shippingFee ? 'Kurir Uji' : '',
    fulfillment_window: 'Hari ini, setelah konfirmasi', pickup_deadline: new Date(Date.now() + 4 * 3600000).toISOString(), notes: 'Seluruh produk'
  })
  assert.equal(offered.status, 200, offered.text)
  const accepted = await buyer.request('POST', `/buyer/orders/${id}/accept`, { offer_version: offered.data.offer_version })
  assert.equal(accepted.status, 200, accepted.text)
  return accepted.data
}

export async function action(owner, id, name, body = {}) {
  const result = await owner.request('POST', `/orders/${id}/${name}`, body)
  assert.equal(result.status, 200, result.text)
  return result.data
}
