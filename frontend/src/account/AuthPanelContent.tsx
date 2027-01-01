import {
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { registrationPassword } from './password'
import {
  DEFAULT_COUNTRY,
  formatCountdown,
  formatNationalMobileDisplay,
  type AuthChannel,
  type AuthMode,
  type OtpChallenge,
} from './otp'
import type { Identity } from './session'
import { OtpCodeInput } from './OtpCodeInput'

const emptyGuide = { ...registrationPassword('', ''), hasPassword: false }

function guidanceFor(passwordValue: string, emailValue: string) {
  return { ...registrationPassword(passwordValue, emailValue), hasPassword: passwordValue !== '' }
}

export type AuthNoticeTone = 'info' | 'warning' | 'success'

export type AuthViewProps = {
  titleRef?: RefObject<HTMLHeadingElement | null>
  heading: string
  kicker: string
  channel: AuthChannel
  mode: AuthMode
  register: boolean
  email: string
  mobileInput: string
  otpCode: string
  challenge: OtpChallenge | null
  expiresRemainingSeconds: number
  resendRemainingSeconds: number
  sendRetrySeconds?: number
  verifyRetrySeconds?: number
  expired: boolean
  exhausted: boolean
  busy: boolean
  busyLabel?: string
  allowOtpEdits?: boolean
  showVerificationLabels?: boolean
  error?: string
  notice?: string
  noticeTone?: AuthNoticeTone
  otpSuccess?: boolean
  successDestination?: string
  unavailableSession?: boolean
  checkingSession?: boolean
  customer?: Identity | null
  onChannelChange: (channel: AuthChannel) => void
  onModeChange: (mode: AuthMode) => void
  onRegisterToggle: (next: boolean) => void
  onEmailChange: (value: string) => void
  onMobileChange: (value: string) => void
  onOtpCodeChange: (value: string) => void
  onRequestOtp: () => void
  onVerifyOtp: () => void
  onResendOtp: () => void
  onChangeDestination: () => void
  onPasswordSubmit: (email: string, password: string) => void
  onRetrySession?: () => void
  onSignOut?: () => void
  onEdit?: () => void
  onSuccessDone?: () => void
}

function EyeIcon({ visible }: { visible: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true">
      <path d="M1.5 12s4-7 10.5-7 10.5 7 10.5 7-4 7-10.5 7S1.5 12 1.5 12Z" />
      <circle cx="12" cy="12" r="3.1" />
      {visible && <path d="m3 3 18 18" />}
    </svg>
  )
}

function MailIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true">
      <rect x="2.2" y="4" width="15.6" height="12" rx="2" />
      <path d="m3 5.2 7 5.3 7-5.3" />
    </svg>
  )
}

function PhoneIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true">
      <rect x="5.2" y="2.1" width="9.6" height="15.8" rx="2.1" />
      <path d="M8.8 15h2.4" />
    </svg>
  )
}

function AlertGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <circle cx="10" cy="10" r="7.5" />
      <path d="M10 6.2v4.6M10 13.8v.1" strokeLinecap="round" />
    </svg>
  )
}

function CheckGlyph() {
  return (
    <svg width="26" height="26" viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <circle cx="14" cy="14" r="11.5" />
      <path d="m9.2 14.3 3.3 3.3 6.5-6.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function AuthPanelContent(props: AuthViewProps) {
  const {
    titleRef,
    heading,
    kicker,
    channel,
    mode,
    register,
    email,
    mobileInput,
    otpCode,
    challenge,
    expiresRemainingSeconds,
    resendRemainingSeconds,
    sendRetrySeconds = 0,
    verifyRetrySeconds = 0,
    expired,
    exhausted,
    busy,
    busyLabel,
    allowOtpEdits,
    showVerificationLabels = true,
    error,
    notice,
    noticeTone = 'info',
    otpSuccess,
    successDestination,
    unavailableSession,
    checkingSession,
    customer,
    onChannelChange,
    onModeChange,
    onRegisterToggle,
    onEmailChange,
    onMobileChange,
    onOtpCodeChange,
    onRequestOtp,
    onVerifyOtp,
    onResendOtp,
    onChangeDestination,
    onPasswordSubmit,
    onRetrySession,
    onSignOut,
    onEdit,
    onSuccessDone,
  } = props

  const [showPassword, setShowPassword] = useState(false)
  const [password, setPassword] = useState('')
  const [guide, setGuide] = useState(emptyGuide)
  const emailTabRef = useRef<HTMLButtonElement>(null)
  const mobileTabRef = useRef<HTMLButtonElement>(null)
  const emailInputRef = useRef<HTMLInputElement>(null)
  const mobileInputRef = useRef<HTMLInputElement>(null)
  const passwordInputRef = useRef<HTMLInputElement>(null)

  const showChannelTabs = !customer && !unavailableSession && !checkingSession && !otpSuccess && mode !== 'otp-verify'
  const stageKey = customer
    ? 'signed-in'
    : unavailableSession
      ? 'unavailable'
      : checkingSession
        ? 'checking'
        : otpSuccess
          ? 'otp-success'
          : `${channel}-${mode}-${register ? 'reg' : 'in'}`

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, current: AuthChannel) {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault()
      const next: AuthChannel = current === 'email' ? 'mobile' : 'email'
      onChannelChange(next)
      requestAnimationFrame(() => {
        if (next === 'email') emailTabRef.current?.focus()
        else mobileTabRef.current?.focus()
      })
    } else if (event.key === 'Home') {
      event.preventDefault()
      onChannelChange('email')
      requestAnimationFrame(() => emailTabRef.current?.focus())
    } else if (event.key === 'End') {
      event.preventDefault()
      onChannelChange('mobile')
      requestAnimationFrame(() => mobileTabRef.current?.focus())
    }
  }

  function handleOtpEntrySubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || sendRetrySeconds > 0) return
    onRequestOtp()
  }

  function handleVerifySubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || expired || exhausted || verifyRetrySeconds > 0) return
    onVerifyOtp()
  }

  function handlePasswordFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    if (register) setGuide(guidanceFor(password, email))
    setShowPassword(false)
    onPasswordSubmit(email, password)
  }

  const resendLocked = busy || resendRemainingSeconds > 0
  const verifyDisabled = busy || expired || exhausted || otpCode.length !== 6 || verifyRetrySeconds > 0
  const editsLocked = busy && !allowOtpEdits
  const tabsLocked = busy && (mode === 'password' || !allowOtpEdits)
  const mobileDisplay = formatNationalMobileDisplay(mobileInput, DEFAULT_COUNTRY)

  return (
    <section className="account-content">
      <div className="account-kicker">{kicker}</div>
      <h2 ref={titleRef} tabIndex={-1} id="account-title">{heading}</h2>

      {showChannelTabs && (
        <div
          className="auth-channels"
          role="tablist"
          aria-label="Sign-in method"
          data-channel={channel}
        >
          <span className="auth-channel-indicator" aria-hidden="true" />
          <button
            ref={emailTabRef}
            id="auth-tab-email"
            type="button"
            role="tab"
            aria-selected={channel === 'email'}
            aria-controls="auth-panel-email"
            tabIndex={channel === 'email' ? 0 : -1}
            disabled={tabsLocked}
            onClick={() => onChannelChange('email')}
            onKeyDown={event => handleTabKeyDown(event, 'email')}
          >
            <MailIcon />
            <span>Email</span>
          </button>
          <button
            ref={mobileTabRef}
            id="auth-tab-mobile"
            type="button"
            role="tab"
            aria-selected={channel === 'mobile'}
            aria-controls="auth-panel-mobile"
            tabIndex={channel === 'mobile' ? 0 : -1}
            disabled={tabsLocked}
            onClick={() => onChannelChange('mobile')}
            onKeyDown={event => handleTabKeyDown(event, 'mobile')}
          >
            <PhoneIcon />
            <span>Mobile Number</span>
          </button>
        </div>
      )}

      {error && (
        <div className="account-message" role="alert" data-visible="true">
          <AlertGlyph />
          <span>{error}</span>
        </div>
      )}
      {!error && notice && (
        <p className="account-status" role="status" data-tone={noticeTone}>
          {notice}
        </p>
      )}

      <div key={stageKey} className="auth-stage">
        {customer ? (
          <>
            <div className="account-identity">
              {customer.email !== null && (
                <div className="account-identity-row">
                  <span>Email address</span>
                  <strong>{customer.email}</strong>
                  {showVerificationLabels && <small>Email unverified</small>}
                </div>
              )}
              {customer.maskedPhone && (
                <div className="account-identity-row">
                  <span>Mobile number</span>
                  <strong className="account-tabular">{customer.maskedPhone}</strong>
                  {showVerificationLabels && <small>Verified mobile number</small>}
                </div>
              )}
            </div>
            <p className="auth-note">
              Your bag and wishlist stay on this browser and don’t sync with your account yet.
            </p>
            <button
              type="button"
              className="account-primary"
              disabled={busy}
              onClick={onSignOut}
            >
              {busy ? 'Signing out…' : 'Sign out'}
            </button>
          </>
        ) : unavailableSession ? (
          <div className="auth-single-action">
            <button className="account-primary" type="button" onClick={onRetrySession}>
              Try again
            </button>
          </div>
        ) : checkingSession ? (
          <div className="auth-checking" role="status" aria-live="polite">
            <span className="auth-spinner" aria-hidden="true" />
            <span>Restoring your MallVerse session…</span>
          </div>
        ) : otpSuccess ? (
          <div className="auth-success">
            <div className="auth-success-icon">
              <CheckGlyph />
            </div>
            <p className="auth-success-copy">
              Verification complete for{' '}
              <strong className="account-tabular">{successDestination ?? challenge?.maskedDestination}</strong>.
            </p>
            {onSuccessDone && (
              <button type="button" className="account-primary" onClick={onSuccessDone}>
                Return to preview
              </button>
            )}
          </div>
        ) : mode === 'otp-verify' && challenge ? (
          <form method="post" className="auth-form" noValidate aria-busy={busy} onSubmit={handleVerifySubmit}>
            <div className="otp-destination">
              <div>
                <span className="otp-destination-label">
                  Code sent to
                </span>
                <strong className="otp-destination-value account-tabular">
                  {challenge.maskedDestination}
                </strong>
              </div>
              <button
                type="button"
                className="otp-change-btn"
                disabled={editsLocked}
                onClick={onChangeDestination}
              >
                {challenge.channel === 'email' ? 'Change email' : 'Change mobile number'}
              </button>
            </div>

            <div className="otp-entry-block">
              <OtpCodeInput
                id="auth-otp-code"
                value={otpCode}
                disabled={busy || expired || exhausted}
                invalid={!!error || expired || exhausted}
                describedBy="otp-timing-hint"
                label={`6-digit verification code sent to ${challenge.maskedDestination}`}
                onChange={next => {
                  onEdit?.()
                  onOtpCodeChange(next)
                }}
              />

              <div id="otp-timing-hint" className="otp-meta-row">
                <span className="otp-expiry account-tabular" data-expired={expired || exhausted}>
                  {exhausted
                    ? 'Attempt limit reached'
                    : expired
                      ? 'Code expired'
                      : `Expires in ${formatCountdown(expiresRemainingSeconds)}`}
                </span>
                <button
                  type="button"
                  className="otp-resend-btn"
                  disabled={resendLocked}
                  onClick={onResendOtp}
                >
                  {resendRemainingSeconds > 0
                    ? `Resend in ${formatCountdown(resendRemainingSeconds)}`
                    : 'Resend code'}
                </button>
              </div>
              <span className="auth-sr-only" role="status">
                {expired ? 'Code expired.' : ''}
                {resendRemainingSeconds === 0 && !busy ? ' You can request a new code.' : ''}
              </span>
            </div>

            <button
              type="submit"
              className="account-primary"
              disabled={verifyDisabled}
            >
              {busy ? (
                <span className="auth-btn-content">
                  <span className="auth-spinner auth-spinner-dark" aria-hidden="true" />
                  <span>{busyLabel ?? 'Verifying…'}</span>
                </span>
              ) : (
                verifyRetrySeconds > 0 ? `Try again in ${formatCountdown(verifyRetrySeconds)}` : 'Verify & Continue'
              )}
            </button>

            {challenge.channel === 'email' && (
              <p className="auth-helper">
                Used a password before?{' '}
                <button
                  type="button"
                  className="auth-inline-link"
                  disabled={editsLocked}
                  onClick={() => {
                    onEdit?.()
                    onRegisterToggle(false)
                    onModeChange('password')
                  }}
                >
                  Continue with password
                </button>
              </p>
            )}
          </form>
        ) : channel === 'mobile' ? (
          <form
            id="auth-panel-mobile"
            role="tabpanel"
            aria-labelledby="auth-tab-mobile"
            method="post"
            className="auth-form"
            noValidate
            aria-busy={busy}
            onSubmit={handleOtpEntrySubmit}
          >
            <label htmlFor="customer-mobile">Mobile number</label>
            <div className="mobile-input-group">
              <span className="country-prefix" aria-label={`Country code: ${DEFAULT_COUNTRY.label} ${DEFAULT_COUNTRY.dialCode}`}>
                <span className="country-code">{DEFAULT_COUNTRY.code}</span>
                <span className="country-dial account-tabular">{DEFAULT_COUNTRY.dialCode}</span>
              </span>
              <input
                ref={mobileInputRef}
                id="customer-mobile"
                type="tel"
                name="mobile"
                inputMode="numeric"
                autoComplete="tel-national"
                placeholder={DEFAULT_COUNTRY.placeholder}
                maxLength={16}
                readOnly={editsLocked}
                value={mobileDisplay}
                onChange={event => {
                  onEdit?.()
                  onMobileChange(event.currentTarget.value)
                }}
              />
            </div>
            <p className="auth-field-hint">
              India ({DEFAULT_COUNTRY.dialCode}) supported. We’ll send a 6-digit one-time code.
            </p>
            <button type="submit" className="account-primary" disabled={busy || sendRetrySeconds > 0}>
              {busy ? (
                <span className="auth-btn-content">
                  <span className="auth-spinner auth-spinner-dark" aria-hidden="true" />
                  <span>{busyLabel ?? 'Sending code…'}</span>
                </span>
              ) : (
                sendRetrySeconds > 0 ? `Try again in ${formatCountdown(sendRetrySeconds)}` : 'Send OTP'
              )}
            </button>
          </form>
        ) : mode === 'otp-entry' ? (
          <form
            id="auth-panel-email"
            role="tabpanel"
            aria-labelledby="auth-tab-email"
            method="post"
            className="auth-form"
            noValidate
            aria-busy={busy}
            onSubmit={handleOtpEntrySubmit}
          >
            <label htmlFor="customer-email">Email address</label>
            <input
              ref={emailInputRef}
              id="customer-email"
              type="email"
              name="email"
              autoComplete="email"
              placeholder="name@example.com"
              maxLength={320}
              readOnly={editsLocked}
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              onChange={event => {
                onEdit?.()
                onEmailChange(event.currentTarget.value)
              }}
            />
            <button type="submit" className="account-primary" disabled={busy || sendRetrySeconds > 0}>
              {busy ? (
                <span className="auth-btn-content">
                  <span className="auth-spinner auth-spinner-dark" aria-hidden="true" />
                  <span>{busyLabel ?? 'Sending code…'}</span>
                </span>
              ) : (
                sendRetrySeconds > 0 ? `Try again in ${formatCountdown(sendRetrySeconds)}` : 'Send OTP'
              )}
            </button>
            <div className="auth-divider" aria-hidden="true">
              <span>or</span>
            </div>
            <button
              type="button"
              className="account-secondary"
              disabled={editsLocked}
              onClick={() => {
                onEdit?.()
                onRegisterToggle(false)
                onModeChange('password')
              }}
            >
              Continue with password
            </button>
          </form>
        ) : (
          <form
            id="auth-panel-email"
            role="tabpanel"
            aria-labelledby="auth-tab-email"
            method="post"
            className="auth-form"
            aria-busy={busy}
            onSubmit={handlePasswordFormSubmit}
          >
            <label htmlFor="customer-email">Email address</label>
            <input
              ref={emailInputRef}
              id="customer-email"
              type="email"
              name="email"
              autoComplete="username"
              placeholder="name@example.com"
              required
              maxLength={320}
              readOnly={busy}
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              onChange={event => {
                onEdit?.()
                const nextEmail = event.currentTarget.value
                onEmailChange(nextEmail)
                if (register) setGuide(guidanceFor(password, nextEmail))
              }}
            />
            <label htmlFor="customer-password">Password</label>
            <div className="account-password" key={String(register)}>
              <input
                ref={passwordInputRef}
                id="customer-password"
                type={showPassword ? 'text' : 'password'}
                name="password"
                required
                readOnly={busy}
                autoComplete={register ? 'new-password' : 'current-password'}
                autoCapitalize="none"
                spellCheck={false}
                value={password}
                aria-describedby={register ? 'password-help' : undefined}
                onChange={event => {
                  onEdit?.()
                  const nextPassword = event.currentTarget.value
                  setPassword(nextPassword)
                  if (register) setGuide(guidanceFor(nextPassword, email))
                }}
              />
              <button
                type="button"
                aria-controls="customer-password"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword(value => !value)}
              >
                <EyeIcon visible={showPassword} />
              </button>
            </div>
            {register && (
              <div id="password-help">
                <ul className="password-checks" data-has-password={guide.hasPassword}>
                  {Object.entries(guide.checks).map(([label, met]) => (
                    <li key={label} data-met={met}>
                      <span aria-hidden="true">{met ? '✓' : guide.hasPassword ? '✕' : '○'}</span>
                      <span className="auth-sr-only">{met ? 'Met' : 'Required'} — </span>
                      {label}
                    </li>
                  ))}
                </ul>
                <p aria-live="polite" aria-atomic="true">
                  <span className="auth-sr-only">
                    {Object.values(guide.checks).filter(Boolean).length} of 5 requirements met.{' '}
                  </span>
                  {guide.suggestion}
                </p>
              </div>
            )}
            <button type="submit" className="account-primary" disabled={busy}>
              {busy ? (
                <span className="auth-btn-content">
                  <span className="auth-spinner auth-spinner-dark" aria-hidden="true" />
                  <span>{register ? 'Creating account…' : 'Signing in…'}</span>
                </span>
              ) : register ? 'Create account' : 'Sign in'}
            </button>
            <div className="account-footer-links">
              <p className="account-switch">
                {register ? 'Already have an account?' : 'New to MallVerse?'}{' '}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setShowPassword(false)
                    setPassword('')
                    setGuide(emptyGuide)
                    onEdit?.()
                    onRegisterToggle(!register)
                  }}
                >
                  {register ? 'Sign in' : 'Create an account'}
                </button>
              </p>
              <button
                type="button"
                className="auth-back-link"
                disabled={busy}
                onClick={() => {
                  setShowPassword(false)
                  setPassword('')
                  setGuide(emptyGuide)
                  onEdit?.()
                  onRegisterToggle(false)
                  onModeChange('otp-entry')
                }}
              >
                <span aria-hidden="true">←</span> Back to one-time code
              </button>
            </div>
          </form>
        )}
      </div>
    </section>
  )
}
