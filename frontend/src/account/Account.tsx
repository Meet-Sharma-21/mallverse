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
import {
  EMAIL_OTP_UNAVAILABLE_MESSAGE,
  MOBILE_OTP_UNAVAILABLE_MESSAGE,
  validateEmailIdentity,
  validateMobileIdentity,
  type AuthChannel,
  type AuthMode,
} from './otp'
import { registrationPassword } from './password'
import { createSession } from './session'
import './account.css'

const account = createSession(fetch)
const notices = {
  expired: 'Your session ended. Sign in again to continue.',
  registered: 'Registration request received. Sign in with your email and password.',
  'signed-out': 'You’re signed out. Your bag and wishlist are still on this browser.',
}

export function Account({ onOverlay }: { onOverlay: (overlay: Overlay) => void }) {
  const open = useContext(CustomerOverlay) === 'account'
  const { state, customer, notice, pending, error } = useSyncExternalStore(account.subscribe, account.snapshot)
  const [channel, setChannel] = useState<AuthChannel>('email')
  const [mode, setMode] = useState<AuthMode>('otp-entry')
  const [register, setRegister] = useState(false)
  const [email, setEmail] = useState('')
  const [mobileInput, setMobileInput] = useState('')
  const [validation, setValidation] = useState('')
  const [localNotice, setLocalNotice] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDialogElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const broadcast = useRef<BroadcastChannel | null>(null)
  const pointer = useRef(false)

  useEffect(() => {
    const check = () => { if (!document.hidden) void account.restore() }
    const close = () => panel.current?.close()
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
    }
  }, [])

  useEffect(() => {
    if (!customer) return
    const timer = window.setInterval(() => {
      if (!document.hidden) void account.restore()
    }, 60000)
    return () => window.clearInterval(timer)
  }, [customer])

  useLayoutEffect(() => {
    if (!open) return
    if (!panel.current?.open) panel.current?.showModal()
    title.current?.focus({ preventScroll: true })
  }, [open, state, notice])

  function resetFeedback() {
    setValidation('')
    setLocalNotice('')
    if (error) account.clearFeedback()
  }

  function dismiss() {
    onOverlay(null)
    if (!pending) {
      setRegister(false)
      setChannel('email')
      setMode('otp-entry')
    }
    setValidation('')
    setLocalNotice('')
    account.clearFeedback()
    trigger.current?.focus({ preventScroll: true })
    if (pointer.current && document.querySelector('.mall-view[data-inspection="walking"]')) {
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>('.store-tour, .mall-stage canvas[tabindex]')?.focus({ preventScroll: true })
      })
    }
  }

  function handleRequestOtp() {
    setValidation('')
    setLocalNotice('')
    if (error) account.clearFeedback()
    if (channel === 'email') {
      const checked = validateEmailIdentity(email)
      if (!checked.ok) {
        setValidation(checked.message)
        return
      }
      // OTP backend endpoints are not connected in this phase.
      // Never make requests to unimplemented routes or pretend a code was sent.
      setLocalNotice(EMAIL_OTP_UNAVAILABLE_MESSAGE)
      return
    }
    const checked = validateMobileIdentity(mobileInput)
    if (!checked.ok) {
      setValidation(checked.message)
      return
    }
    setLocalNotice(MOBILE_OTP_UNAVAILABLE_MESSAGE)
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
    setLocalNotice('')
    const changed = await account.submit(register ? 'register' : 'login', {
      email: submittedEmail.trim(),
      password: submittedPassword,
    })
    if (changed) broadcast.current?.postMessage('refresh')
    if (account.snapshot().notice === 'registered') {
      setRegister(false)
      setMode('password')
    }
  }

  const heading = customer
    ? 'Your account'
    : state === 'unavailable'
      ? 'Session unavailable'
      : state === 'checking'
        ? 'Checking session…'
        : mode === 'password'
          ? register ? 'Create an account' : 'Welcome back'
          : channel === 'mobile'
            ? 'Sign in by mobile'
            : 'Welcome back'

  const kicker = customer
    ? 'Signed in'
    : mode === 'password' && register
      ? 'Registration'
      : 'Customer account'

  const activeNotice = localNotice || (notice ? notices[notice] : undefined)
  const activeNoticeTone = localNotice ? 'warning' : 'info'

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
          if (!pending) {
            setRegister(false)
            setChannel('email')
            setMode('otp-entry')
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
          onKeyDown={event => event.stopPropagation()}
          onClick={event => { if (event.target === panel.current) panel.current.close() }}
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
                onClick={() => panel.current?.close()}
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
                otpCode=""
                challenge={null}
                expiresRemainingSeconds={0}
                resendRemainingSeconds={0}
                expired={false}
                exhausted={false}
                busy={!!pending}
                error={validation || error}
                notice={activeNotice}
                noticeTone={activeNoticeTone}
                unavailableSession={state === 'unavailable'}
                checkingSession={state === 'checking'}
                customer={customer}
                onChannelChange={next => {
                  resetFeedback()
                  setChannel(next)
                  setRegister(false)
                  setMode('otp-entry')
                }}
                onModeChange={next => {
                  resetFeedback()
                  setMode(next)
                }}
                onRegisterToggle={next => {
                  resetFeedback()
                  setRegister(next)
                }}
                onEmailChange={setEmail}
                onMobileChange={setMobileInput}
                onOtpCodeChange={() => {}}
                onRequestOtp={handleRequestOtp}
                onVerifyOtp={() => {}}
                onResendOtp={() => {}}
                onChangeDestination={() => {
                  resetFeedback()
                  setMode('otp-entry')
                }}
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
