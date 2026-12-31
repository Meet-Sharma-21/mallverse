import { useEffect, useState } from 'react'
import atrium from '../home/arrival-atrium.webp'
import { AuthPanelContent } from './AuthPanelContent'
import {
  makePreviewChallenge,
  PREVIEW_EMAIL,
  PREVIEW_MOBILE_NATIONAL,
  PREVIEW_SCENARIOS,
  resolveInitialScenario,
  type PreviewScenarioId,
} from './authPreviewData'
import {
  maskDestination,
  validateEmailIdentity,
  validateMobileIdentity,
  validateOtpCode,
  type AuthChannel,
  type AuthMode,
  type OtpChallenge,
} from './otp'
import './account.css'
import './authPreview.css'

function getScenario(id: PreviewScenarioId) {
  return PREVIEW_SCENARIOS.find(item => item.id === id) ?? PREVIEW_SCENARIOS[0]
}

export function AuthPreviewApp() {
  const initial = getScenario(resolveInitialScenario(window.location.search))
  const [scenarioId, setScenarioId] = useState<PreviewScenarioId>(initial.id)
  const [channel, setChannel] = useState<AuthChannel>(initial.channel)
  const [mode, setMode] = useState<AuthMode>(initial.mode)
  const [register, setRegister] = useState(Boolean(initial.register))
  const [email, setEmail] = useState(PREVIEW_EMAIL)
  const [mobileInput, setMobileInput] = useState(PREVIEW_MOBILE_NATIONAL)
  const [otpCode, setOtpCode] = useState(initial.otpCode ?? '')
  const [challenge, setChallenge] = useState<OtpChallenge | null>(
    initial.mode === 'otp-verify' ? makePreviewChallenge(initial.channel) : null,
  )
  const [expiresRemaining, setExpiresRemaining] = useState(initial.expiresRemaining ?? 0)
  const [resendRemaining, setResendRemaining] = useState(initial.resendRemaining ?? 0)
  const [expired, setExpired] = useState(Boolean(initial.expired))
  const [exhausted, setExhausted] = useState(Boolean(initial.exhausted))
  const [busy, setBusy] = useState(Boolean(initial.busy))
  const [busyLabel, setBusyLabel] = useState<string | undefined>(initial.busyLabel)
  const [error, setError] = useState<string | undefined>(initial.error)
  const [notice, setNotice] = useState<string | undefined>(initial.notice)
  const [noticeTone, setNoticeTone] = useState<'info' | 'warning' | 'success'>(initial.noticeTone ?? 'info')
  const [otpSuccess, setOtpSuccess] = useState(Boolean(initial.otpSuccess))
  const [customer, setCustomer] = useState<(typeof PREVIEW_SCENARIOS)[number]['customer']>(initial.customer ?? null)

  const hideBar = new URLSearchParams(window.location.search).get('chrome') === '0'

  function applyScenario(id: PreviewScenarioId) {
    const scenario = getScenario(id)
    setScenarioId(scenario.id)
    setChannel(scenario.channel)
    setMode(scenario.mode)
    setRegister(Boolean(scenario.register))
    setEmail(PREVIEW_EMAIL)
    setMobileInput(PREVIEW_MOBILE_NATIONAL)
    setOtpCode(scenario.otpCode ?? '')
    setChallenge(scenario.mode === 'otp-verify' ? makePreviewChallenge(scenario.channel) : null)
    setExpiresRemaining(scenario.expiresRemaining ?? 0)
    setResendRemaining(scenario.resendRemaining ?? 0)
    setExpired(Boolean(scenario.expired))
    setExhausted(Boolean(scenario.exhausted))
    setBusy(Boolean(scenario.busy))
    setBusyLabel(scenario.busyLabel)
    setError(scenario.error)
    setNotice(scenario.notice)
    setNoticeTone(scenario.noticeTone ?? 'info')
    setOtpSuccess(Boolean(scenario.otpSuccess))
    setCustomer(scenario.customer ?? null)
  }

  // Countdown tick only for interactive preview inspection (stops when zero or busy).
  useEffect(() => {
    if (mode !== 'otp-verify' || otpSuccess || busy || (expiresRemaining <= 0 && resendRemaining <= 0)) return
    const timer = window.setInterval(() => {
      setExpiresRemaining(value => {
        if (value <= 1) {
          setExpired(true)
          return 0
        }
        return value - 1
      })
      setResendRemaining(value => (value > 0 ? value - 1 : 0))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [mode, otpSuccess, busy, expiresRemaining, resendRemaining])

  function handleInteractiveRequestOtp() {
    setError(undefined)
    setNotice(undefined)
    if (channel === 'email') {
      const checked = validateEmailIdentity(email)
      if (!checked.ok) {
        setError(checked.message)
        return
      }
      setChallenge({
        ...makePreviewChallenge('email'),
        identity: checked.identity,
        maskedDestination: maskDestination('email', checked.identity),
      })
    } else {
      const checked = validateMobileIdentity(mobileInput)
      if (!checked.ok) {
        setError(checked.message)
        return
      }
      setChallenge({
        ...makePreviewChallenge('mobile'),
        identity: checked.identity,
        maskedDestination: maskDestination('mobile', checked.identity),
      })
    }
    setOtpCode('')
    setExpired(false)
    setExhausted(false)
    setExpiresRemaining(300)
    setResendRemaining(30)
    setMode('otp-verify')
    setNotice('Simulated OTP requested. No email or SMS was sent.')
    setNoticeTone('info')
  }

  function handleInteractiveVerifyOtp() {
    const checked = validateOtpCode(otpCode)
    if (!checked.ok) {
      setError(checked.message)
      return
    }
    setError(undefined)
    setOtpSuccess(true)
    setNotice('Preview only — no real session or cookie was created.')
    setNoticeTone('success')
  }

  function handleInteractiveResend() {
    setError(undefined)
    setOtpCode('')
    setExpired(false)
    setExhausted(false)
    setExpiresRemaining(300)
    setResendRemaining(30)
    setNotice('Simulated resend requested. No email or SMS was sent.')
    setNoticeTone('info')
  }

  const heading = customer
    ? 'Your account'
    : otpSuccess
      ? 'You’re verified'
      : mode === 'otp-verify'
        ? 'Enter your code'
        : mode === 'password'
          ? register ? 'Create an account' : 'Welcome back'
          : channel === 'mobile'
            ? 'Sign in by mobile'
            : 'Welcome back'

  const kicker = customer
    ? 'Signed in'
    : otpSuccess
      ? 'Preview state'
      : mode === 'otp-verify'
        ? 'Verification code'
        : mode === 'password' && register
          ? 'Registration'
          : 'Customer account'

  return (
    <div className="auth-preview-shell">
      <div className="auth-preview-backdrop" aria-hidden="true">
        <img src={atrium} alt="" />
        <div className="auth-preview-scrim" />
      </div>

      <main className="auth-preview-stage" aria-label="Authentication interface preview">
        <div
          className="account-panel auth-preview-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="account-title"
        >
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
              aria-label="Reset preview"
              onClick={() => applyScenario('email-entry')}
            >
              ×
            </button>
            <AuthPanelContent
              heading={heading}
              kicker={kicker}
              channel={channel}
              mode={mode}
              register={register}
              email={email}
              mobileInput={mobileInput}
              otpCode={otpCode}
              challenge={challenge}
              expiresRemainingSeconds={expiresRemaining}
              resendRemainingSeconds={resendRemaining}
              expired={expired}
              exhausted={exhausted}
              busy={busy}
              busyLabel={busyLabel}
              error={error}
              notice={notice}
              noticeTone={noticeTone}
              otpSuccess={otpSuccess}
              successDestination={challenge?.maskedDestination}
              customer={customer}
              onChannelChange={next => {
                setError(undefined)
                setNotice(undefined)
                setCustomer(null)
                setOtpSuccess(false)
                setChannel(next)
                setRegister(false)
                setMode('otp-entry')
              }}
              onModeChange={next => {
                setError(undefined)
                setNotice(undefined)
                setMode(next)
              }}
              onRegisterToggle={next => {
                setError(undefined)
                setNotice(undefined)
                setRegister(next)
              }}
              onEmailChange={setEmail}
              onMobileChange={setMobileInput}
              onOtpCodeChange={setOtpCode}
              onRequestOtp={handleInteractiveRequestOtp}
              onVerifyOtp={handleInteractiveVerifyOtp}
              onResendOtp={handleInteractiveResend}
              onChangeDestination={() => {
                setError(undefined)
                setNotice(undefined)
                setMode('otp-entry')
              }}
              onPasswordSubmit={() => {
                setError(undefined)
                setNotice('Preview only — password submission is disabled here.')
                setNoticeTone('warning')
              }}
              onSignOut={() => applyScenario('email-entry')}
              onEdit={() => {
                setError(undefined)
                setNotice(undefined)
              }}
              onSuccessDone={() => applyScenario('email-entry')}
            />
          </div>
        </div>
      </main>

      {!hideBar && (
        <aside className="auth-preview-bar" aria-label="Preview state controls">
          <div className="auth-preview-badge">Dev Preview · Synthetic Data · Not Real Auth</div>
          <div className="auth-preview-buttons">
            {PREVIEW_SCENARIOS.map(item => (
              <button
                key={item.id}
                type="button"
                aria-pressed={scenarioId === item.id}
                onClick={() => applyScenario(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </aside>
      )}
    </div>
  )
}
