import { NormalizedApiError, toApiError } from '~/composables/useApi'

export interface BuyerSession {
  authenticated: boolean
  email?: string
  csrf_token?: string
}

export interface BuyerChallenge {
  challenge_id: string
  expires_at: string
  resend_after: string
}

/** Passwordless buyer identity, deliberately independent from the OWNER store. */
export function useBuyerAccess() {
  const session = useState<BuyerSession>('buyer-access-session', () => ({ authenticated: false }))
  const loaded = useState<boolean>('buyer-access-loaded', () => false)
  const loading = useState<boolean>('buyer-access-loading', () => false)
  const config = useRuntimeConfig()
  // Buyer cookies must never be sent to a configured third-party API origin.
  const configured = String(config.public.apiBase || '/api/v1')
  const base = configured.startsWith('/') && !configured.startsWith('//') ? configured.replace(/\/$/, '') : '/api/v1'
  const authenticated = computed(() => session.value.authenticated)
  const email = computed(() => session.value.email || '')

  async function request<T>(path: string, opts: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
    body?: unknown
    query?: Record<string, unknown>
  } = {}): Promise<T> {
    if (!path.startsWith('/') || path.startsWith('//')) throw new Error('Jalur permintaan pembeli tidak valid.')
    const headers: Record<string, string> = {}
    const mutating = opts.method && opts.method !== 'GET'
    if (mutating && session.value.csrf_token) headers['X-CSRF-Token'] = session.value.csrf_token
    try {
      return await $fetch(`${base}${path}`, {
        method: opts.method || 'GET', body: opts.body as never, query: opts.query as never,
        headers, credentials: 'same-origin', cache: 'no-store', retry: 0
      }) as T
    }
    catch (cause) {
      const error = toApiError(cause)
      if (error.status === 401 && !path.startsWith('/buyer/access/')) {
        session.value = { authenticated: false }
        loaded.value = true
      }
      throw new NormalizedApiError(error.message, error.code, error.status)
    }
  }

  async function loadSession(): Promise<BuyerSession> {
    loading.value = true
    try {
      session.value = await request<BuyerSession>('/buyer/access/session')
      loaded.value = true
      return session.value
    }
    finally { loading.value = false }
  }

  async function requestCode(address: string): Promise<BuyerChallenge> {
    return request<BuyerChallenge>('/buyer/access/request', { method: 'POST', body: { email: address.trim().toLowerCase() } })
  }

  async function verifyCode(challengeId: string, code: string): Promise<BuyerSession> {
    session.value = await request<BuyerSession>('/buyer/access/verify', { method: 'POST', body: { challenge_id: challengeId, code } })
    loaded.value = true
    return session.value
  }

  async function logout(): Promise<void> {
    await request('/buyer/access/logout', { method: 'POST', body: {} })
    session.value = { authenticated: false }
    loaded.value = true
  }

  async function exchangeLink(token: string): Promise<{ order_id: string, expires_at: string }> {
    return request('/order-access/exchange', { method: 'POST', body: { token } })
  }

  return { session, authenticated, email, loaded, loading, loadSession, requestCode, verifyCode, logout, request, exchangeLink }
}
