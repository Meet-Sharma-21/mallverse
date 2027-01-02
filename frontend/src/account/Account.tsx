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
import { shopping, useShopping } from '../shopping/useShopping'
import { accountCustomerFromProfile, createAccountClient, MAX_SAVED_ADDRESSES } from './accountApi'
import { AuthPanelContent } from './AuthPanelContent'
import { createCustomerAccountStore } from './customerAccountStore'
import { AccountExperience, type AccountPendingAction } from './experience/AccountExperience'
import {
  accountCustomerFromIdentity,
  customerInitial,
  type AccountSection,
} from './experience/accountModel'
import './experience/accountExperience.css'
import { createOtpClient, validateMobileIdentity, type AuthChannel, type AuthMode } from './otp'
import { createOtpFlow } from './otpFlow'
import { registrationPassword } from './password'
import { createSession } from './session'
import './account.css'

const account = createSession(fetch)
const otpClient = createOtpClient(fetch)
const accountApi = createAccountClient(fetch)
const accountStore = createCustomerAccountStore(accountApi, {
  onUnauthorized: () => { void account.revalidate() },
})
const emptyOrders = [] as const
const emptyAddresses = [] as const
const notices = {
  expired: 'Your session ended. Sign in again to continue.',
  registered: 'Registration request received. Sign in with your email and password.',
  'signed-out': 'You’re signed out. Your bag and wishlist are still on this browser.',
}

export function Account({ onOverlay }: { onOverlay: (overlay: Overlay) => void }) {
  const open = useContext(CustomerOverlay) === 'account'
  const { state, customer, notice, pending, error } = useSyncExternalStore(account.subscribe, account.snapshot)
  const accountState = useSyncExternalStore(accountStore.subscribe, accountStore.snapshot)
  const shoppingState = useShopping()
  const { guest } = shoppingState
  const [channel, setChannel] = useState<AuthChannel>('email')
  const [passwordMode, setPasswordMode] = useState(false)
  const [register, setRegister] = useState(false)
  const [sectionState, setSectionState] = useState<{ forCustomer: string | null; section: AccountSection }>({
    forCustomer: null,
    section: 'overview',
  })
  const [email, setEmail] = useState('')
  const [mobileInput, setMobileInput] = useState('')
  const [validation, setValidation] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDialogElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const broadcast = useRef<BroadcastChannel | null>(null)
  const pointer = useRef(false)
  const closing = useRef(false)
  const handoff = useRef<'bag' | 'saved' | 'catalogue' | null>(null)
  const [otp] = useState(() => createOtpFlow({
    requestCode: otpClient.requestCode,
    verifyCode: payload => account.verifyOtp(() => otpClient.verifyCode(payload), payload.signal),
  }))
  const otpState = useSyncExternalStore(otp.subscribe, otp.snapshot)
  const [, tick] = useState(0)
  const timing = otp.timing()
  const mode: AuthMode = passwordMode ? 'password' : otpState.challenge ? 'otp-verify' : 'otp-entry'
  const activeCustomerId = customer?.id ?? null

  // Guard every private read by the current authenticated customer ID so previous
  // customer details can never render during an account switch or sign-out.
  const matchesActiveCustomer = activeCustomerId !== null && accountState.customerId === activeCustomerId
  const activeProfile = matchesActiveCustomer ? accountState.profile : null
  const activeAddresses = matchesActiveCustomer ? accountState.addresses : emptyAddresses
  const profileStatus = matchesActiveCustomer
    ? (accountState.profileStatus === 'idle' && open ? 'loading' : accountState.profileStatus)
    : (activeCustomerId ? 'loading' : 'idle')
  const addressesStatus = matchesActiveCustomer
    ? (accountState.addressesStatus === 'idle' && open ? 'loading' : accountState.addressesStatus)
    : (activeCustomerId ? 'loading' : 'idle')
  const profileError = matchesActiveCustomer ? accountState.profileError : undefined
  const addressesError = matchesActiveCustomer ? accountState.addressesError : undefined
  const pendingMutation = matchesActiveCustomer ? accountState.pendingMutation : null
  const mutatingAddressId = matchesActiveCustomer ? accountState.mutatingAddressId : null
  const accountFeedback = matchesActiveCustomer ? accountState.feedback : undefined

  const accountCustomer = customer
    ? (activeProfile ? accountCustomerFromProfile(activeProfile) : accountCustomerFromIdentity(customer))
    : null
  const triggerInitial = accountCustomer ? customerInitial(accountCustomer) : null
  const isAuthShoppingReady = shoppingState.mode === 'auth-ready' && shoppingState.auth.snapshot !== null
  const isAuthShoppingSyncing = shoppingState.mode === 'checking' || shoppingState.mode === 'auth-loading'
  const isAuthShoppingUnavailable = shoppingState.mode === 'auth-error'
  const shoppingSummary = customer
    ? isAuthShoppingReady && shoppingState.auth.snapshot
      ? {
          bagCount: shoppingState.auth.snapshot.summary.bag_unit_count,
          wishlistCount: shoppingState.auth.snapshot.summary.wishlist_count,
          syncMode: 'synced' as const,
        }
      : isAuthShoppingUnavailable
        ? { bagCount: null, wishlistCount: null, syncMode: 'unavailable' as const }
        : isAuthShoppingSyncing
          ? { bagCount: null, wishlistCount: null, syncMode: 'syncing' as const }
          : { bagCount: null, wishlistCount: null, syncMode: 'syncing' as const }
    : {
        bagCount: guest.bag.reduce((total, line) => total + BigInt(line.quantity), 0n),
        wishlistCount: guest.saved.length,
        syncMode: 'local' as const,
      }
  const section: AccountSection = sectionState.forCustomer === activeCustomerId ? sectionState.section : 'overview'
  const setSection = (next: AccountSection) => setSectionState({ forCustomer: activeCustomerId, section: next })

  const pendingAction: AccountPendingAction = pending === 'logout'
    ? 'signout'
    : pendingMutation

  const sectionFeedback = accountFeedback && accountFeedback.scope === section
    ? accountFeedback
    : undefined
  const experienceStatusMessage = error || sectionFeedback?.message
  const experienceStatusTone: 'info' | 'warning' | 'success' = error
    ? 'warning'
    : (sectionFeedback?.tone ?? 'info')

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
    accountStore.bindCustomer(activeCustomerId)
    if (open && activeCustomerId) {
      accountStore.refreshForOpen()
    } else {
      accountStore.abortReads()
    }
  }, [open, activeCustomerId])

  useEffect(() => {
    const detachUnauthorized = shopping.setUnauthorizedHandler(() => { void account.revalidate() })
    let bound: ReturnType<typeof account.snapshot> | undefined
    const syncShopping = () => {
      const session = account.snapshot()
      shopping.setGuestAuthPending(session.pending === 'login' || session.pending === 'otp')
      if (session.pending) return
      if (bound?.customer === session.customer && bound?.state === session.state &&
          bound?.sessionEpoch === session.sessionEpoch && bound?.lastTransition === session.lastTransition) return
      bound = session
      shopping.bindSession(session.customer?.id ?? null, session.sessionEpoch, {
        state: session.state,
        interactiveSignIn: session.lastTransition === 'login' || session.lastTransition === 'otp',
        revalidate: session.lastTransition === 'revalidate',
      })
    }
    const detachShopping = account.subscribe(syncShopping)
    syncShopping()
    return () => {
      detachUnauthorized()
      detachShopping()
      accountStore.dispose()
    }
  }, [])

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
  }, [open, state, notice, mode, activeCustomerId, section, otpState.challenge?.challengeId, otp])

  function resetFeedback() {
    setValidation('')
    otp.clearError()
    accountStore.clearFeedback()
    if (error) account.clearFeedback()
  }

  function dismiss() {
    closing.current = false
    const nextHandoff = handoff.current
    handoff.current = null
    otp.reset()
    accountStore.abortReads()
    if (pending && pending !== 'otp') {
      setSectionState({ forCustomer: activeCustomerId, section: 'overview' })
    } else {
      setRegister(false)
      setChannel('email')
      setPasswordMode(false)
      setSectionState({ forCustomer: null, section: 'overview' })
    }
    setValidation('')
    setEmail('')
    setMobileInput('')
    account.clearFeedback()
    if (nextHandoff === 'bag' || nextHandoff === 'saved') {
      window.dispatchEvent(new CustomEvent('mallverse:open-shopping', { detail: nextHandoff }))
      return
    }
    if (open) onOverlay(null)
    if (nextHandoff === 'catalogue') {
      if (location.hash !== '#catalogue') location.hash = 'catalogue'
      return
    }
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

  function closePanel(nextHandoff: 'bag' | 'saved' | 'catalogue' | null = null) {
    if (!panel.current?.open) return
    handoff.current = nextHandoff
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

  const heading = state === 'unavailable'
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

  const kicker = mode === 'otp-verify'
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
            setSection('overview')
          }
          onOverlay('account')
        }}
      >
        {triggerInitial ? (
          <span aria-hidden="true">{triggerInitial}</span>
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
          data-view={accountCustomer ? 'account' : 'auth'}
          aria-labelledby={accountCustomer ? 'acct-title' : 'account-title'}
          onClose={dismiss}
          onCancel={event => {
            event.preventDefault()
            closePanel()
          }}
          onKeyDown={event => event.stopPropagation()}
          onClick={event => { if (event.target === panel.current) closePanel() }}
        >
          {open && (accountCustomer ? (
            <AccountExperience
              key={accountCustomer.id}
              titleRef={title}
              titleId="acct-title"
              customer={accountCustomer}
              section={section}
              orders={emptyOrders}
              addresses={activeAddresses}
              shoppingSummary={shoppingSummary}
              isModalDialog={false}
              profileEditable
              profileStatus={profileStatus}
              profileError={profileError}
              ordersAvailable={false}
              addressesAvailable
              addressesEditable
              addressesStatus={addressesStatus}
              addressesError={addressesError}
              addressesCountLimit={MAX_SAVED_ADDRESSES}
              busy={!!pending || !!pendingMutation}
              pendingAction={pendingAction}
              mutatingAddressId={mutatingAddressId}
              statusMessage={experienceStatusMessage}
              statusTone={experienceStatusTone}
              onSectionChange={next => {
                if (error) account.clearFeedback()
                accountStore.clearFeedback()
                setSection(next)
              }}
              onSelectOrder={() => {}}
              onRetryProfile={() => {
                accountStore.clearFeedback()
                void accountStore.loadProfile(true)
              }}
              onRetryAddresses={() => {
                accountStore.clearFeedback()
                void accountStore.loadAddresses(true)
              }}
              onClearStatus={() => accountStore.clearFeedback()}
              onSaveProfile={async draft => {
                if (error) account.clearFeedback()
                const outcome = await accountStore.saveProfile(draft)
                return outcome.ok
              }}
              onSaveAddress={async (draft, editingId) => {
                if (error) account.clearFeedback()
                const outcome = editingId
                  ? await accountStore.updateAddress(editingId, draft)
                  : await accountStore.createAddress(draft)
                // Return to list if removed elsewhere (404) so the customer sees the refreshed list.
                return outcome.ok || (editingId !== null && outcome.code === 'not_found')
              }}
              onSetDefaultAddress={async id => {
                if (error) account.clearFeedback()
                const outcome = await accountStore.setDefaultAddress(id)
                return outcome.ok
              }}
              onDeleteAddress={async id => {
                if (error) account.clearFeedback()
                const outcome = await accountStore.deleteAddress(id)
                return outcome.ok || outcome.code === 'not_found'
              }}
              onOpenBag={() => closePanel('bag')}
              onOpenWishlist={() => closePanel('saved')}
              onBrowseCatalogue={() => closePanel('catalogue')}
              onSignOut={() => {
                shopping.pauseForAuthTransition()
                void account.submit('logout').then(changed => {
                  if (changed) broadcast.current?.postMessage('refresh')
                  else shopping.resumeAfterFailedLogout()
                })
              }}
              onClose={() => closePanel()}
            />
          ) : (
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
                onClick={() => closePanel()}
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
                customer={null}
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
                  shopping.pauseForAuthTransition()
                  void account.submit('logout').then(changed => {
                    if (changed) broadcast.current?.postMessage('refresh')
                    else shopping.resumeAfterFailedLogout()
                  })
                }}
                onEdit={resetFeedback}
              />
            </div>
          ))}
        </dialog>,
        document.body,
      )}
    </>
  )
}
