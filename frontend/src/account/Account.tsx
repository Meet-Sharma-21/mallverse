import {
  useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { CustomerOverlay, type Overlay } from '../customerOverlay'
import atrium from '../home/arrival-atrium.webp'
import { registrationPassword } from './password'
import { createSession } from './session'
import './account.css'

const account = createSession(fetch)
const notices = {
  expired: 'Your session ended. Sign in again to continue.',
  registered: 'Registration request received. Sign in with your email and password.',
  'signed-out': 'You’re signed out. Your bag and wishlist are still on this browser.',
}

function guidanceFor(form: HTMLFormElement) {
  const password = form.elements.namedItem('password') as HTMLInputElement
  const email = form.elements.namedItem('email') as HTMLInputElement
  return { ...registrationPassword(password.value, email.value), hasPassword: password.value !== '' }
}

const emptyGuide = { ...registrationPassword('', ''), hasPassword: false }

function CredentialsForm({ register, busy, onSwitch, onSubmit, onEdit }: {
  onEdit: () => void
  register: boolean
  busy: boolean
  onSwitch: () => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
}) {
  const [show, setShow] = useState(false)
  const [guide, setGuide] = useState(emptyGuide)
  return <form method="post" aria-busy={busy} onChange={event => {
    onEdit()
    if (register) setGuide(guidanceFor(event.currentTarget))
  }} onSubmit={event => {
    if (register) setGuide(guidanceFor(event.currentTarget))
    setShow(false)
    onSubmit(event)
  }}>
    <label htmlFor="customer-email">Email address</label>
    <input id="customer-email" type="email" name="email" autoComplete="username" required
      maxLength={320} readOnly={busy} autoCapitalize="none" spellCheck={false} />
    <label htmlFor="customer-password">Password</label>
    <div className="account-password" key={String(register)}>
      <input id="customer-password" type={show ? 'text' : 'password'} name="password" required readOnly={busy}
        autoComplete={register ? 'new-password' : 'current-password'} autoCapitalize="none" spellCheck={false}
        aria-describedby={register ? 'password-help' : undefined} />
      <button type="button" aria-controls="customer-password" aria-label={show ? 'Hide password' : 'Show password'} onClick={() => setShow(!show)}>
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M1.5 12s4-7 10.5-7 10.5 7 10.5 7-4 7-10.5 7S1.5 12 1.5 12Z" />
          <circle cx="12" cy="12" r="3.2" />
          {show && <path d="m3 3 18 18" />}
        </svg>
      </button>
    </div>
    {register && <div id="password-help">
      <ul className="password-checks" data-has-password={guide.hasPassword}>
        {Object.entries(guide.checks).map(([label, met]) =>
          <li key={label} data-met={met}>
            <span aria-hidden="true">{met ? '✓' : guide.hasPassword ? '✕' : '○'}</span>
            <span className="password-accessible">{met ? 'Met' : 'Required'} — </span>{label}
          </li>)}
      </ul>
      <p aria-live="polite" aria-atomic="true">
        <span className="password-accessible">{Object.values(guide.checks).filter(Boolean).length} of 5 requirements met. </span>
        {guide.suggestion}
      </p>
    </div>}
    <button type="submit" className="account-primary" disabled={busy}>
      {busy ? register ? 'Creating account…' : 'Signing in…' : register ? 'Create account' : 'Sign in'}
    </button>
    <p className="account-switch">{register ? 'Already have an account?' : 'New to MallVerse?'}{' '}
      <button type="button" disabled={busy} onClick={() => { setShow(false); setGuide(emptyGuide); onSwitch() }}>
        {register ? 'Sign in' : 'Create an account'}
      </button>
    </p>
  </form>
}

export function Account({ onOverlay }: { onOverlay: (overlay: Overlay) => void }) {
  const open = useContext(CustomerOverlay) === 'account'
  const { state, customer, notice, pending, error } = useSyncExternalStore(account.subscribe, account.snapshot)
  const [register, setRegister] = useState(false)
  const [validation, setValidation] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDialogElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const channel = useRef<BroadcastChannel | null>(null)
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
      channel.current = new BroadcastChannel('mallverse-session')
      channel.current.onmessage = () => account.revalidate()
    } catch {
      // Restricted browser contexts still recheck on focus and visibility changes.
      channel.current = null
    }
    return () => {
      window.removeEventListener('hashchange', close)
      window.removeEventListener('online', check)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
      channel.current?.close()
      channel.current = null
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
  }, [open, register, state, notice])

  function dismiss() {
    onOverlay(null)
    if (!pending) setRegister(false)
    setValidation('')
    account.clearFeedback()
    trigger.current?.focus({ preventScroll: true })
    if (pointer.current && document.querySelector('.mall-view[data-inspection="walking"]')) {
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>('.store-tour, .mall-stage canvas[tabindex]')?.focus({ preventScroll: true })
      })
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const form = event.currentTarget
    const password = form.elements.namedItem('password') as HTMLInputElement
    const email = form.elements.namedItem('email') as HTMLInputElement
    const problem = register ? guidanceFor(form).error
      : Array.from(password.value).length > 128 ? 'Passwords can contain up to 128 characters.' : ''
    if (problem) {
      setValidation(problem)
      password.focus()
      return
    }
    setValidation('')
    const changed = await account.submit(register ? 'register' : 'login', {
      email: email.value.trim(), password: password.value,
    })
    if (changed) channel.current?.postMessage('refresh')
    if (account.snapshot().notice === 'registered') setRegister(false)
  }

  const heading = customer ? 'Your account' : state === 'unavailable' ? 'Session unavailable'
    : state === 'checking' ? 'Checking session…' : register ? 'Create an account' : 'Welcome back'
  return <>
    <button ref={trigger} type="button" className="account-trigger" aria-haspopup="dialog"
      aria-label={customer ? 'Your account' : 'Account'} title={customer ? 'Your account' : 'Account'}
      onClick={event => {
        pointer.current = event.detail > 0
        if (state !== 'guest') void account.restore()
        if (!pending) setRegister(false)
        onOverlay('account')
      }}>
      {customer ? <span aria-hidden="true">{customer.email[0].toUpperCase()}</span> :
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" aria-hidden="true">
          <circle cx="12" cy="7.3" r="4.1" /><path d="M3.8 21a8.2 8.2 0 0 1 16.4 0" />
        </svg>}
    </button>
    {createPortal(<dialog ref={panel} className="account-panel" aria-labelledby="account-title" onClose={dismiss}
      onKeyDown={event => event.stopPropagation()} onClick={event => { if (event.target === panel.current) panel.current.close() }}>
      {open && <div className="account-spread">
        <div className="account-picture" aria-hidden="true">
          <img src={atrium} alt="" />
          <span>MallVerse</span>
          <small>Grand Atrium</small>
        </div>
        <button type="button" className="account-close" aria-label="Close account" onClick={() => panel.current?.close()}>×</button>
        <section className="account-content">
          <div className="account-kicker">{customer ? 'Signed in' : register ? 'Registration' : 'Customer account'}</div>
          <h2 ref={title} tabIndex={-1} id="account-title">{heading}</h2>
          <div className="account-message" role="alert">{validation || error}</div>
          {notice && <p role="status">{notices[notice]}</p>}
          {customer ? <>
            <div className="account-identity">
              <span>Email address</span>
              <strong>{customer.email}</strong>
              <span>Email unverified</span>
            </div>
            <p>Your bag and wishlist stay in this browser. They don’t sync with your account.</p>
            <button type="button" className="account-primary" disabled={!!pending} onClick={async () => {
              if (await account.submit('logout')) channel.current?.postMessage('refresh')
            }}>{pending ? 'Signing out…' : 'Sign out'}</button>
          </> : state === 'unavailable' ?
            <button className="account-primary" type="button" onClick={account.restore}>Try again</button>
            : state === 'guest' && <CredentialsForm register={register} busy={!!pending} onSubmit={submit}
              onEdit={() => { setValidation(''); if (error) account.clearFeedback() }}
              onSwitch={() => { account.clearFeedback(); setValidation(''); setRegister(!register) }} />}
        </section>
      </div>}
    </dialog>, document.body)}
  </>
}
