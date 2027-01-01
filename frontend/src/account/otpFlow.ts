import {
  validateEmailIdentity,
  validateMobileIdentity,
  validateOtpCode,
  type AuthChannel,
  type OtpChallenge,
  type OtpService,
  type OtpVerifyResult,
} from './otp.ts'

type Pending = 'send' | 'resend' | 'verify'
type Flow = Readonly<{
  challenge: OtpChallenge | null
  code: string
  pending?: Pending
  error?: string
  expiresAt: number
  resendAt: number
  sendRetryAt: number
  verifyRetryAt: number
}>

const empty = { challenge: null, code: '', expiresAt: 0, resendAt: 0 }
const unavailable = 'We couldn’t reach the verification service. Check your connection and try again.'
const replaced = 'That code request is no longer active. Request a new code to continue.'

export function createOtpFlow(api: {
  requestCode: OtpService['requestCode']
  verifyCode: (...args: Parameters<OtpService['verifyCode']>) => Promise<OtpVerifyResult | undefined>
}, now = () => performance.now()) {
  let state: Flow = { ...empty, sendRetryAt: 0, verifyRetryAt: 0 }
  let active: AbortController | undefined
  const listeners = new Set<() => void>()

  function publish(next: Flow) {
    state = next
    listeners.forEach(listener => listener())
  }

  const remaining = (at: number) => Math.max(0, Math.ceil((at - now()) / 1000))

  function timing() {
    const expiry = remaining(state.expiresAt)
    const sendRetry = remaining(state.sendRetryAt)
    return {
      expiry,
      resend: Math.max(remaining(state.resendAt), sendRetry),
      sendRetry,
      verifyRetry: remaining(state.verifyRetryAt),
      expired: state.challenge !== null && expiry === 0,
    }
  }

  function reset() {
    const previous = active
    active = undefined
    previous?.abort()
    // A new view cannot cancel the server's Retry-After.
    publish({ ...empty, sendRetryAt: state.sendRetryAt, verifyRetryAt: state.verifyRetryAt })
  }

  async function perform<T>(pending: Pending, action: (signal: AbortSignal) => Promise<T>) {
    if (active) return
    const controller = new AbortController()
    active = controller
    publish({ ...state, pending, error: undefined })
    try {
      return await action(controller.signal)
    } catch {
      if (active === controller) publish({ ...state, error: unavailable })
    } finally {
      if (active === controller) {
        active = undefined
        publish({ ...state, pending: undefined })
      }
    }
  }

  function retryAt(seconds?: number) {
    return seconds ? now() + seconds * 1000 : 0
  }

  async function send(channel: AuthChannel, identity: string, challengeId?: string) {
    await perform(challengeId ? 'resend' : 'send', async signal => {
      const started = now()
      const result = await api.requestCode({ channel, identity, challengeId, signal })
      if (signal.aborted) return

      if (result.ok) {
        const challenge = result.challenge
        publish({
          ...state,
          challenge,
          code: '',
          expiresAt: started + challenge.expiresInSeconds * 1000,
          resendAt: now() + challenge.resendAfterSeconds * 1000,
        })
      } else if (challengeId && result.status === 401) {
        publish({ ...state, ...empty, error: replaced })
      } else {
        publish({
          ...state,
          error: result.message,
          sendRetryAt: Math.max(state.sendRetryAt, retryAt(result.retryAfterSeconds)),
        })
      }
    })
  }

  return {
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    timing,
    reset,
    clearError() {
      if (state.error) publish({ ...state, error: undefined })
    },
    setCode(code: string) {
      if (!active) publish({ ...state, code, error: undefined })
    },
    async request(channel: AuthChannel, rawIdentity: string) {
      if (active || state.challenge || timing().sendRetry) return
      const checked = channel === 'email' ? validateEmailIdentity(rawIdentity) : validateMobileIdentity(rawIdentity)
      if (!checked.ok) {
        publish({ ...state, error: checked.message })
        return
      }
      await send(channel, checked.identity)
    },
    async resend() {
      const challenge = state.challenge
      if (!challenge || timing().resend) return
      await send(challenge.channel, challenge.identity, challenge.challengeId)
    },
    async verify() {
      const challenge = state.challenge
      const { expired, verifyRetry } = timing()
      if (active || !challenge || expired || verifyRetry) return
      const checked = validateOtpCode(state.code)
      if (!checked.ok) {
        publish({ ...state, error: checked.message })
        return
      }
      return perform('verify', async signal => {
        const { channel, identity, challengeId } = challenge
        const result = await api.verifyCode({ channel, identity, challengeId, code: checked.code, signal })
        if (signal.aborted || !result) return
        if (result.ok) {
          publish({ ...state, ...empty })
          return true
        } else {
          publish({
            ...state,
            code: result.status === 401 || result.status === 422 ? '' : state.code,
            error: result.message,
            verifyRetryAt: Math.max(state.verifyRetryAt, retryAt(result.retryAfterSeconds)),
          })
        }
      })
    },
  }
}
