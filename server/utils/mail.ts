import { isProduction, serverConfig } from './config'

export interface MailInput {
  to: string
  subject: string
  text: string
  idempotencyKey: string
}

/** Real HTTP delivery only; a successful response means provider acceptance, not inbox delivery. */
export async function sendMail(input: MailInput): Promise<{ id: string }> {
  const cfg = serverConfig()
  const sender = cfg.orderEmailFrom.match(/<([^<>]+)>$/)?.[1] || cfg.orderEmailFrom
  if (/[\r\n]/.test(cfg.orderEmailFrom) || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(sender)
    || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(input.to)
    || !input.subject || /[\r\n]/.test(input.subject)
    || !input.idempotencyKey || input.idempotencyKey.length > 256) {
    throw new Error('Layanan email belum siap.')
  }
  let base = 'https://api.resend.com'
  if (cfg.orderEmailApiBase) {
    let local: URL
    try { local = new URL(cfg.orderEmailApiBase) }
    catch { throw new Error('Layanan email belum siap.') }
    const explicitEnv = process.env.NUXT_APP_ENV || process.env.APP_ENV
    if (isProduction(cfg) || !['development', 'test'].includes(cfg.appEnv)
      || !explicitEnv || !['development', 'test'].includes(explicitEnv)
      || !['127.0.0.1', '[::1]'].includes(local.hostname) || local.protocol !== 'http:'
      || local.username || local.password || local.search || local.hash || local.pathname !== '/') {
      throw new Error('Layanan email belum siap.')
    }
    base = local.origin
  }
  else if (!cfg.resendApiKey || /@resend\.dev$/i.test(sender)) {
    throw new Error('Layanan email belum siap.')
  }
  try {
    const response = await fetch(`${base}/emails`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(base === 'https://api.resend.com' ? { Authorization: `Bearer ${cfg.resendApiKey}` } : {}),
        'Idempotency-Key': input.idempotencyKey
      },
      body: JSON.stringify({ from: cfg.orderEmailFrom, to: [input.to], subject: input.subject, text: input.text }),
      signal: AbortSignal.timeout(15_000),
      redirect: 'error'
    })
    if (!response.ok) throw new Error('Provider rejected delivery')
    const body = await response.json() as { id?: unknown }
    if (typeof body.id !== 'string' || !body.id || body.id.length > 255) throw new Error('Invalid provider response')
    return { id: body.id }
  }
  catch {
    // Never expose provider payloads, API keys, recipient addresses, or OTP content.
    throw new Error('Email gagal dikirim. Silakan coba lagi nanti.')
  }
}
