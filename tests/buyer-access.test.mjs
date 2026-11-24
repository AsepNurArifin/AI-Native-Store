import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startRuntime } from './helpers/storefront-runtime.mjs'
import { guestClient } from './helpers/guest-client.mjs'
import { verifyBuyer } from './helpers/buyer-fixtures.mjs'

const codeFrom = (runtime, email) => String([...runtime.emails].reverse().find(entry => [].concat(entry.to).includes(email))?.text || '').match(/\b\d{6}\b/)?.[0]

test('Passwordless access challenge boundaries and provider failure', async t => {
  const runtime = await startRuntime()
  t.after(runtime.stop)
  const { sql, origin } = runtime

  await t.test('concurrent requests consume only one send, wrong attempts commit and block the correct code', async () => {
    const client = guestClient(origin), email = 'limited@shaf.test'
    const results = await Promise.all([client.request('POST', '/buyer/access/request', { email }), client.request('POST', '/buyer/access/request', { email })])
    assert.deepEqual(results.map(r => r.status).sort(), [200, 429], results.map(r => r.text).join('\n'))
    const requested = results.find(r => r.status === 200).data
    assert.equal(runtime.emails.filter(entry => [].concat(entry.to).includes(email)).length, 1)
    const code = codeFrom(runtime, email)
    const bad = code === '000000' ? '000001' : '000000'
    for (let attempt = 0; attempt < 5; attempt++) {
      const rejected = await client.request('POST', '/buyer/access/verify', { challenge_id: requested.challenge_id, code: bad })
      assert.equal(rejected.status, 401, rejected.text)
    }
    const rightTooLate = await client.request('POST', '/buyer/access/verify', { challenge_id: requested.challenge_id, code })
    assert.equal(rightTooLate.status, 401, rightTooLate.text)
    const challenge = (await sql`select attempts,consumed_at from buyer_challenges where id=${requested.challenge_id}`)[0]
    assert.equal(challenge.attempts, 5)
    assert.ok(challenge.consumed_at)
    assert.equal((await client.request('GET', '/buyer/access/session')).data.authenticated, false)
  })

  await t.test('expired and already-consumed OTP cannot create a new session', async () => {
    const expiredClient = guestClient(origin), email = 'expired@shaf.test'
    const request = await expiredClient.request('POST', '/buyer/access/request', { email })
    assert.equal(request.status, 200, request.text)
    await sql`update buyer_challenges set expires_at=now()-interval '1 second' where id=${request.data.challenge_id}`
    const expired = await expiredClient.request('POST', '/buyer/access/verify', { challenge_id: request.data.challenge_id, code: codeFrom(runtime, email) })
    assert.equal(expired.status, 401, expired.text)
    const verified = await verifyBuyer(runtime, 'once@shaf.test')
    const repeat = await guestClient(origin).request('POST', '/buyer/access/verify', { challenge_id: verified.challenge.challenge_id, code: verified.code })
    assert.equal(repeat.status, 401, repeat.text)
    const sessions = await sql`select s.id from buyer_sessions s join buyers b on b.id=s.buyer_id where b.email='once@shaf.test'`
    assert.equal(sessions.length, 1)
    const logout = await verified.client.request('POST', '/buyer/access/logout', {})
    assert.equal(logout.status, 200, logout.text)
    assert.equal((await verified.client.request('GET', '/buyer/access/session')).data.authenticated, false)
  })

  await t.test('failed email send is never reported as authenticated or usable challenge', async () => {
    const client = guestClient(origin), email = 'failed@shaf.test'
    runtime.setEmailFailure(true)
    const requested = await client.request('POST', '/buyer/access/request', { email })
    assert.equal(requested.status, 503, requested.text)
    const challenge = (await sql`select id,sent_at from buyer_challenges where email=${email}`)[0]
    assert.equal(challenge.sent_at, null)
    const unusable = await client.request('POST', '/buyer/access/verify', { challenge_id: challenge.id, code: '000000' })
    assert.equal(unusable.status, 401, unusable.text)
    assert.equal(runtime.emails.some(entry => [].concat(entry.to).includes(email)), false)
    runtime.setEmailFailure(false)
  })

  await t.test('cross-origin request and verification cannot initiate a session', async () => {
    const client = guestClient(origin)
    const result = await client.request('POST', '/buyer/access/request', { email: 'origin@shaf.test' }, { headers: { Origin: 'https://untrusted.test' } })
    assert.equal(result.status, 403, result.text)
    assert.equal((await sql`select id from buyer_challenges where email='origin@shaf.test'`).length, 0)
  })
})
