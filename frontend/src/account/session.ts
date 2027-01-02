import { isValidMaskedPhone, mergeSignal, type OtpVerifyResult } from './otp.ts'
import { requestApi } from '../api/transport.ts'

export type Identity = Readonly<{
  id: string
  email: string | null
  maskedPhone?: string | null
}>
type Credentials = { email: string; password: string }
type Action = 'login' | 'register' | 'logout'
export type SessionTransition = 'initial' | 'restore' | 'login' | 'otp' | 'logout' | 'expired' | 'revalidate'
type Session = Readonly<{
  customer: Identity | null
  state: 'checking' | 'guest' | 'authenticated' | 'unavailable'
  sessionEpoch: number
  lastTransition: SessionTransition
  pending?: Action | 'otp'
  notice?: 'expired' | 'registered' | 'signed-out'
  error?: string
}>

type Result = { status: number; customer?: Identity; code?: string; retry?: string | null }
const unavailable = 'We couldn’t check your session. Check your connection and try again.'
const sessionLockName = 'mallverse.account.cookie.v1'

export function canLockBrowserSession(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'
}

export function withBrowserSessionLock<T>(work: () => Promise<T>): Promise<T> {
  return canLockBrowserSession() ? navigator.locks.request(sessionLockName, work) : work()
}

export async function checkShoppingCustomer(id: string, signal: AbortSignal): Promise<'match' | 'changed' | 'unavailable'> {
  const result = await request(fetch, 'me', undefined, signal)
  if (result.customer) return result.customer.id === id ? 'match' : 'changed'
  return result.status === 401 ? 'changed' : 'unavailable'
}

function parseIdentity(payload: unknown): Identity | null {
  if (!payload || typeof payload !== 'object') return null
  const { id, email, masked_phone: maskedPhone } = payload as Record<string, unknown>
  if (typeof id !== 'string' || !id) return null
  const normalizedEmail = email === undefined ? null : email
  if (normalizedEmail !== null && (typeof normalizedEmail !== 'string' || !normalizedEmail.includes('@'))) {
    return null
  }
  if (maskedPhone !== undefined && maskedPhone !== null && !isValidMaskedPhone(maskedPhone)) {
    return null
  }
  const normalizedPhone = typeof maskedPhone === 'string' ? maskedPhone.trim() : null
  if (normalizedEmail === null && normalizedPhone === null) return null
  return normalizedPhone !== null
    ? { id, email: normalizedEmail, maskedPhone: normalizedPhone }
    : { id, email: normalizedEmail }
}

// Auth never enters the catalogue cache. The browser alone manages the cookie.
async function request(fetcher: typeof fetch, route: Action | 'me', credentials?: Credentials, signal?: AbortSignal): Promise<Result> {
  const merged = mergeSignal(signal)
  try {
    const response = await requestApi(fetcher, '/api/v1/auth/' + route, {
      method: route === 'me' ? 'GET' : 'POST',
      credentials: 'include',
      redirect: 'error',
      cache: 'no-store',
      signal: merged.signal,
      headers: {
        Accept: 'application/json, application/problem+json',
        ...(route === 'me' ? {} : { 'X-MallVerse-CSRF': '1' }),
        ...(credentials && { 'Content-Type': 'application/json' }),
      },
      body: credentials ? JSON.stringify(credentials) : undefined,
    })
    const { status } = response
    if (status === 204 || status === 401) return { status }
    if (status === 429) return { status, retry: response.headers.get('Retry-After') }
    if (status === 422) return { status, code: (await response.json()).code }
    if (status !== 200) return { status }
    const customer = parseIdentity(await response.json())
    if (!customer) return { status: 0 }
    return { status, customer }
  } catch {
    return { status: 0 }
  } finally {
    merged.cleanup()
  }
}

function failure(result: Result, action: Action) {
  if (result.status === 429) {
    const seconds = Number(result.retry)
    return Number.isSafeInteger(seconds) && seconds > 0
      ? `Too many attempts. Try again in ${seconds} seconds.`
      : 'Too many attempts. Wait a moment and try again.'
  }
  if (result.status === 403) return 'This request couldn’t be verified. Reload the page and try again.'
  if (action === 'logout') return 'Sign-out wasn’t confirmed. You may still be signed in. Try again.'
  if (result.status === 401) return 'Incorrect email or password. Please try again.'
  if (result.code === 'weak_password') return 'Choose a less predictable passphrase without your email or repeated patterns.'
  if (result.status === 422) return 'Check the email address and password and try again.'
  return 'We couldn’t complete your request. Check your connection and try again.'
}

export function createSession(fetcher: typeof fetch) {
  let snapshot: Session = { state: 'checking', customer: null, sessionEpoch: 0, lastTransition: 'initial' }
  const listeners = new Set<() => void>()
  let read: Promise<void> | undefined
  let revision = 0
  let wasSignedIn = false
  let lastCustomerId: string | null = null
  let recheckAfterSubmit = false
  let revalidating = false

  function publish(next: Session) {
    snapshot = next
    for (const listener of listeners) listener()
    if (recheckAfterSubmit && !next.pending) {
      recheckAfterSubmit = false
      void restore(true)
    }
  }

  function restore(fromRevalidate = false) {
    if (snapshot.pending) return
    if (read) return read
    const version = revision
    const forceNewEpoch = fromRevalidate || revalidating
    if (snapshot.state === 'unavailable') {
      publish({ ...snapshot, state: 'checking', customer: null })
    }
    read = request(fetcher, 'me').then(({ customer, status }) => {
      if (version !== revision) return
      revalidating = false
      if (customer) {
        const changedIdentity = lastCustomerId !== customer.id
        const nextEpoch = changedIdentity ? snapshot.sessionEpoch + 1 : snapshot.sessionEpoch
        wasSignedIn = true
        lastCustomerId = customer.id
        publish({
          state: 'authenticated',
          customer,
          sessionEpoch: nextEpoch,
          lastTransition: forceNewEpoch ? 'revalidate' : 'restore',
        })
      } else if (status === 401) {
        const notice = wasSignedIn ? 'expired' : snapshot.notice
        const nextEpoch = (wasSignedIn || snapshot.customer !== null)
          ? snapshot.sessionEpoch + 1
          : snapshot.sessionEpoch
        const transition: SessionTransition = wasSignedIn ? 'expired' : (forceNewEpoch ? 'revalidate' : 'restore')
        wasSignedIn = false
        lastCustomerId = null
        publish({
          state: 'guest',
          customer: null,
          sessionEpoch: nextEpoch,
          lastTransition: transition,
          notice,
          error: snapshot.state === 'guest' ? snapshot.error : undefined,
        })
      } else {
        publish({
          state: 'unavailable',
          customer: null,
          sessionEpoch: snapshot.sessionEpoch,
          lastTransition: 'restore',
          error: unavailable,
        })
      }
    }).finally(() => { if (version === revision) read = undefined })
    return read
  }

  function begin(action: NonNullable<Session['pending']>) {
    if (snapshot.pending) return
    // A delayed restore must never undo sign-in or resurrect a signed-out identity.
    revision++
    read = undefined
    const previous = snapshot
    publish({ ...previous, pending: action, error: undefined, notice: undefined })
    return previous
  }

  async function confirmSignIn(id: string, transition: 'login' | 'otp', signal?: AbortSignal) {
    const confirmed = await request(fetcher, 'me', undefined, signal)
    if (signal?.aborted) return false
    if (confirmed.customer?.id === id) {
      wasSignedIn = true
      lastCustomerId = id
      publish({
        state: 'authenticated',
        customer: confirmed.customer,
        sessionEpoch: snapshot.sessionEpoch + 1,
        lastTransition: transition,
      })
      return true
    }
    if (confirmed.status === 401) {
      lastCustomerId = null
      publish({
        state: 'guest',
        customer: null,
        sessionEpoch: snapshot.sessionEpoch + 1,
        lastTransition: 'restore',
        error: 'Your session couldn’t start. Allow cookies for this site and try again.',
      })
    } else {
      publish({
        state: 'unavailable',
        customer: null,
        sessionEpoch: snapshot.sessionEpoch + 1,
        lastTransition: 'restore',
        error: unavailable,
      })
    }
    return false
  }

  async function submit(action: Action, credentials?: Credentials) {
    const previous = begin(action)
    if (!previous) return false
    const finish = async () => {
      const result = await request(fetcher, action, credentials)
      if (action === 'register' && result.status === 204) {
        publish({ state: 'guest', customer: null, sessionEpoch: snapshot.sessionEpoch, lastTransition: 'restore', notice: 'registered' })
        return false
      }
      if (action === 'logout' && result.status === 204) {
        wasSignedIn = false
        lastCustomerId = null
        publish({ state: 'guest', customer: null, sessionEpoch: snapshot.sessionEpoch + 1, lastTransition: 'logout', notice: 'signed-out' })
        return true
      }
      if (action === 'login' && result.customer) {
        return confirmSignIn(result.customer.id, 'login')
      }
      publish({ ...previous, notice: undefined, error: failure(result, action) })
      return false
    }
    try {
      return await (action === 'register' ? finish() : withBrowserSessionLock(finish))
    } catch {
      publish({ ...previous, notice: undefined, error: failure({ status: 0 }, action) })
      return false
    }
  }

  async function verifyOtp(verify: () => Promise<OtpVerifyResult>, signal?: AbortSignal) {
    if (signal?.aborted) return
    const previous = begin('otp')
    if (!previous) return
    let uncertain = false
    try {
      return await withBrowserSessionLock(async () => {
        if (signal?.aborted) return
        const result = await verify()
        if (signal?.aborted) return
        if (result.ok) await confirmSignIn(result.customer.id, 'otp', signal)
        else uncertain = result.status === 0
        return signal?.aborted ? undefined : result
      })
    } finally {
      if (snapshot.pending === 'otp') publish({ ...previous, error: undefined, notice: undefined })
      // Cancellation or a lost response can still leave a cookie in the browser.
      if (signal?.aborted || uncertain) void restore()
    }
  }

  return {
    snapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    restore: () => restore(false),
    // A change from another tab can arrive while an earlier /me is in flight.
    // Discard that response and use the cookie now held by the browser.
    revalidate() {
      if (snapshot.pending) {
        recheckAfterSubmit = true
        return
      }
      revision++
      read = undefined
      revalidating = true
      return restore(true)
    },
    submit,
    verifyOtp,
    clearFeedback() {
      if (!snapshot.pending && snapshot.state !== 'unavailable') publish({ ...snapshot, error: undefined, notice: undefined })
    },
  }
}
