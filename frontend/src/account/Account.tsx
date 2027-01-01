import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { createPortal } from 'react-dom'
import { CustomerOverlay, type Overlay } from '../customerOverlay'
import atrium from '../home/arrival-atrium.webp'
import { AuthPanelContent } from './AuthPanelContent'
import { createOtpClient, validateMobileIdentity, type AuthChannel, type AuthMode } from './otp'
import { createOtpFlow } from './otpFlow'
import { registrationPassword } from './password'
import { createSession } from './session'
import './account.css'

const account = createSession(fetch)
const otpClient = createOtpClient(fetch)
const notices = {
  expired: 'Your session ended. Sign in again to continue.',
  registered: 'Registration request received. Sign in with your email and password.',
  'signed-out': 'You’re signed out. Your bag and wishlist are still on this browser.',
}

export function Account({ onOverlay }: { onOverlay: (overlay: Overlay) => void }) {
  const open = useContext(CustomerOverlay) === 'account'
  const { state, customer, notice, pending, error } = useSyncExternalStore(account.subscribe, account.snapshot)
  const [channel, setChannel] = useState<AuthChannel>('email')
  const [passwordMode, setPasswordMode] = useState(false)
  const [register, setRegister] = useState(false)
  const [email, setEmail] = useState('')
  const [mobileInput, setMobileInput] = useState('')
  const [validation, setValidation] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDialogElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const broadcast = useRef<BroadcastChannel | null>(null)
  const pointer = useRef(false)
  const closing = useRef(false)
  const [otp] = useState(() => createOtpFlow({
    requestCode: otpClient.requestCode,
    verifyCode: payload => account.verifyOtp(() => otpClient.verifyCode(payload), payload.signal),
  }))
  const otpState = useSyncExternalStore(otp.subscribe, otp.snapshot)
  const [, tick] = useState(0)
  const timing = otp.timing()
  const mode: AuthMode = passwordMode ? 'password' : otpState.challenge ? 'otp-verify' : 'otp-entry'

  useEffect(() => {
    const check = () => { if (!document.hidden) void account.restore() }
    const close = () => {
      otp.reset()
      if (panel.current?.open) {
        closing.current = true
        panel.current.close()
      }
    }
    check()
    window.addEventListener('hashchange', close)
    window.addEventListener('online', check)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    try {
      broadcast.current = new BroadcastChannel('mallverse-session')
      broadcast.current.onmessage = () => account.revalidate()
    } catch {
      // Restricted browser contexts still recheck on focus and visibility changes.
      broadcast.current = null
    }
    return () => {
      window.removeEventListener('hashchange', close)
      window.removeEventListener('online', check)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
      broadcast.current?.close()
      broadcast.current = null
      otp.reset()
    }
  }, [otp])

  useEffect(() => {
    if (!open || !(timing.expiry || timing.resend || timing.verifyRetry)) return
    const timer = window.setTimeout(() => tick(value => value + 1), 250)
    return () => window.clearTimeout(timer)
  })

  useEffect(() => {
    if (customer && otp.snapshot().pending !== 'verify') otp.reset()
  }, [customer, otp])

  useEffect(() => {
    if (!customer) return
    const timer = window.setInterval(() => {
      if (!document.hidden) void account.restore()
    }, 60000)
    return () => window.clearInterval(timer)
  }, [customer])

  useLayoutEffect(() => {
    if (!open) {
      if (panel.current?.open) {
        otp.reset()
        closing.current = true
        panel.current.close()
      }
      return
    }
    if (closing.current) return
    if (!panel.current?.open) panel.current?.showModal()
    title.current?.focus({ preventScroll: true })
  }, [open, state, notice, mode, otpState.challenge?.challengeId, otp])

  function resetFeedback() {
    setValidation('')
    otp.clearError()
    if (error) account.clearFeedback()
  }

  function dismiss() {
    closing.current = false
    if (open) onOverlay(null)
    otp.reset()
    if (!pending || pending === 'otp') {
      setRegister(false)
      setChannel('email')
      setPasswordMode(false)
    }
    setValidation('')
    setEmail('')
    setMobileInput('')
    account.clearFeedback()
    trigger.current?.focus({ preventScroll: true })
    if (pointer.current && document.querySelector('.mall-view[data-inspection="walking"]')) {
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>('.store-tour, .mall-stage canvas[tabindex]')?.focus({ preventScroll: true })
      })
    }
  }

  function changeMode(next: AuthMode) {
    resetFeedback()
    otp.reset()
    setPasswordMode(next === 'password')
  }

  function closePanel() {
    if (!panel.current?.open) return
    closing.current = true
    otp.reset()
    panel.current.close()
  }

  async function handlePasswordSubmit(submittedEmail: string, submittedPassword: string) {
    if (pending) return
    const problem = register
      ? registrationPassword(submittedPassword, submittedEmail).error
      : Array.from(submittedPassword).length > 128 ? 'Passwords can contain up to 128 characters.' : ''
    if (problem) {
      setValidation(problem)
      return
    }
    setValidation('')
    const changed = await account.submit(register ? 'register' : 'login', {
      email: submittedEmail.trim(),
      password: submittedPassword,
    })
    if (changed) broadcast.current?.postMessage('refresh')
    if (account.snapshot().notice === 'registered') {
      setRegister(false)
      setPasswordMode(true)
    }
  }

  const heading = customer
    ? 'Your account'
    : state === 'unavailable'
      ? 'Session unavailable'
      : state === 'checking'
        ? 'Checking session…'
        : mode === 'otp-verify'
          ? 'Enter your code'
          : mode === 'password'
            ? register ? 'Create an account' : 'Welcome back'
            : channel === 'mobile'
              ? 'Sign in by mobile'
              : 'Welcome back'

  const kicker = customer
    ? 'Signed in'
    : mode === 'otp-verify'
      ? 'Verification code'
      : mode === 'password' && register
        ? 'Registration'
        : 'Customer account'

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="account-trigger"
        aria-haspopup="dialog"
        aria-label={customer ? 'Your account' : 'Account'}
        title={customer ? 'Your account' : 'Account'}
        onClick={event => {
          pointer.current = event.detail > 0
          if (state !== 'guest') void account.restore()
          if (!pending || pending === 'otp') {
            otp.reset()
            setRegister(false)
            setChannel('email')
            setPasswordMode(false)
          }
          onOverlay('account')
        }}
      >
        {customer?.email ? (
          <span aria-hidden="true">{customer.email[0].toUpperCase()}</span>
        ) : (
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" aria-hidden="true">
            <circle cx="12" cy="7.3" r="4.1" />
            <path d="M3.8 21a8.2 8.2 0 0 1 16.4 0" />
          </svg>
        )}
      </button>

      {createPortal(
        <dialog
          ref={panel}
          className="account-panel"
          aria-labelledby="account-title"
          onClose={dismiss}
          onCancel={event => {
            event.preventDefault()
            closePanel()
          }}
          onKeyDown={event => event.stopPropagation()}
          onClick={event => { if (event.target === panel.current) closePanel() }}
        >
          {open && (
            <div className="account-spread">
              <div className="account-picture" aria-hidden="true">
                <img src={atrium} alt="" />
                <div className="account-picture-frame" />
                <span>MallVerse</span>
                <small>Grand Atrium</small>
              </div>
              <button
                type="button"
                className="account-close"
                aria-label="Close account"
                onClick={closePanel}
              >
                ×
              </button>
              <AuthPanelContent
                titleRef={title}
                heading={heading}
                kicker={kicker}
                channel={channel}
                mode={mode}
                register={register}
                email={email}
                mobileInput={mobileInput}
                otpCode={otpState.code}
                challenge={otpState.challenge}
                expiresRemainingSeconds={timing.expiry}
                resendRemainingSeconds={timing.resend}
                sendRetrySeconds={timing.sendRetry}
                verifyRetrySeconds={timing.verifyRetry}
                expired={timing.expired}
                exhausted={false}
                busy={!!pending || !!otpState.pending}
                busyLabel={otpState.pending === 'resend' ? 'Sending a new code…' : undefined}
                allowOtpEdits={!pending || pending === 'otp'}
                showVerificationLabels={false}
                error={validation || otpState.error || error}
                notice={notice ? notices[notice] : undefined}
                unavailableSession={state === 'unavailable'}
                checkingSession={state === 'checking'}
                customer={customer}
                onChannelChange={next => {
                  if (next === channel && !passwordMode) return
                  changeMode('otp-entry')
                  setChannel(next)
                  setRegister(false)
                }}
                onModeChange={changeMode}
                onRegisterToggle={next => {
                  resetFeedback()
                  setRegister(next)
                }}
                onEmailChange={value => {
                  if (value !== email) otp.reset()
                  setEmail(value)
                }}
                onMobileChange={value => {
                  if (value !== mobileInput) otp.reset()
                  const checked = validateMobileIdentity(value)
                  setMobileInput(checked.ok ? checked.nationalDigits : value)
                }}
                onOtpCodeChange={otp.setCode}
                onRequestOtp={() => {
                  resetFeedback()
                  void otp.request(channel, channel === 'email' ? email : mobileInput)
                }}
                onVerifyOtp={() => {
                  void otp.verify().then(changed => {
                    if (changed) broadcast.current?.postMessage('refresh')
                  })
                }}
                onResendOtp={() => { void otp.resend() }}
                onChangeDestination={() => changeMode('otp-entry')}
                onPasswordSubmit={(submittedEmail, submittedPassword) => {
                  void handlePasswordSubmit(submittedEmail, submittedPassword)
                }}
                onRetrySession={account.restore}
                onSignOut={() => {
                  void account.submit('logout').then(changed => {
                    if (changed) broadcast.current?.postMessage('refresh')
                  })
                }}
                onEdit={resetFeedback}
              />
            </div>
          )}
        </dialog>,
        document.body,
      )}
    </>
  )
}
