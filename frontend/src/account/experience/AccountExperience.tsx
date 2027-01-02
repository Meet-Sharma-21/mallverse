import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { formatNationalMobileDisplay, validateMobileIdentity } from '../otp.ts'
import {
  ACCOUNT_SECTIONS,
  cleanOptionalName,
  customerDisplayName,
  customerInitial,
  customerPrimaryIdentifier,
  draftFromAddress,
  emptyAddressDraft,
  formatAddressSummary,
  formatInrMinor,
  formatOrderDate,
  formatShoppingCount,
  INDIAN_STATES,
  MAX_SAVED_ADDRESSES,
  normalizeAccountText,
  normalizeAddressMobileToNational,
  ORDER_PROGRESS_STEPS,
  orderProgressIndex,
  orderStatusMeta,
  totalOrderUnits,
  validateIndianAddress,
  validateProfileDraft,
  verificationDescription,
  verificationLabel,
  welcomeHeading,
  type AccountCustomer,
  type AccountOrder,
  type AccountSection,
  type AddressDraft,
  type AddressErrors,
  type GuestShoppingSummary,
  type ProfileDraft,
  type ProfileErrors,
  type SavedAddress,
} from './accountModel.ts'

export type AccountResourceState = 'idle' | 'loading' | 'ready' | 'error'
export type AccountPendingAction =
  | 'profile'
  | 'address-create'
  | 'address-update'
  | 'address-delete'
  | 'address-default'
  | 'signout'
  | null

export type AccountExperienceProps = {
  titleRef?: RefObject<HTMLHeadingElement | null>
  titleId?: string
  customer: AccountCustomer
  section: AccountSection
  selectedOrderRef?: string | null
  orders: readonly AccountOrder[]
  addresses: readonly SavedAddress[]
  shoppingSummary?: GuestShoppingSummary
  previewMode?: boolean
  isModalDialog?: boolean
  profileEditable?: boolean
  profileStatus?: AccountResourceState
  profileError?: string
  ordersAvailable?: boolean
  addressesAvailable?: boolean
  addressesEditable?: boolean
  addressesStatus?: AccountResourceState
  addressesError?: string
  addressesCountLimit?: number
  busy?: boolean
  pendingAction?: AccountPendingAction
  mutatingAddressId?: string | null
  statusMessage?: string
  statusTone?: 'info' | 'warning' | 'success'
  onSectionChange: (section: AccountSection) => void
  onSelectOrder: (reference: string | null) => void
  onRetryProfile?: () => void
  onRetryAddresses?: () => void
  onClearStatus?: () => void
  onSaveProfile?: (draft: ProfileDraft) => boolean | void | Promise<boolean | void>
  onSaveAddress?: (draft: AddressDraft, editingId: string | null) => boolean | void | Promise<boolean | void>
  onSetDefaultAddress?: (id: string) => boolean | void | Promise<boolean | void>
  onDeleteAddress?: (id: string) => boolean | void | Promise<boolean | void>
  onOpenBag?: () => void
  onOpenWishlist?: () => void
  onBrowseCatalogue?: () => void
  onSignOut?: () => void
  onClose?: () => void
}

function AvatarGlyph() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <circle cx="12" cy="7.6" r="4" />
      <path d="M4.2 20.6a7.8 7.8 0 0 1 15.6 0" />
    </svg>
  )
}

function BagOutlineIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.5 8h15L21 21H3ZM8.2 10.2V6.3a3.8 3.8 0 0 1 7.6 0v3.9" />
    </svg>
  )
}

function HeartOutlineIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 20.5 4.4 13a4.9 4.9 0 0 1 7-6.9L12 6.8l.6-.7a4.9 4.9 0 0 1 7 6.9Z" />
    </svg>
  )
}

function OrderBoxIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" aria-hidden="true">
      <path d="M3.5 7.5 12 3l8.5 4.5v9L12 21l-8.5-4.5Z" />
      <path d="m3.5 7.5 8.5 4.6 8.5-4.6M12 12.1V21" />
    </svg>
  )
}

function PinIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 21s7-5.8 7-11.2a7 7 0 1 0-14 0C5 15.2 12 21 12 21Z" />
      <circle cx="12" cy="9.8" r="2.5" />
    </svg>
  )
}

function StatusPill({ status }: { status: AccountOrder['status'] }) {
  const meta = orderStatusMeta(status)
  return (
    <span className="acct-status-pill" data-tone={meta.tone}>
      <span aria-hidden="true">{meta.symbol}</span>
      <span>{meta.label}</span>
    </span>
  )
}

function VerificationTag({ state, channel }: { state: AccountCustomer['emailVerification']; channel: 'email' | 'mobile' }) {
  return (
    <span className="acct-verif-tag" data-state={state}>
      <span aria-hidden="true">
        {state === 'verified' ? '✓' : state === 'unverified' ? '○' : '—'}
      </span>
      <span>{verificationLabel(state, channel)}</span>
    </span>
  )
}

export function AccountExperience(props: AccountExperienceProps) {
  const {
    titleRef,
    titleId = 'acct-title',
    customer,
    section,
    selectedOrderRef,
    orders,
    addresses,
    shoppingSummary,
    previewMode = false,
    isModalDialog = true,
    profileEditable = false,
    profileStatus = 'ready',
    profileError,
    ordersAvailable = true,
    addressesAvailable = true,
    addressesEditable = false,
    addressesStatus = 'ready',
    addressesError,
    addressesCountLimit = MAX_SAVED_ADDRESSES,
    busy = false,
    pendingAction = null,
    mutatingAddressId = null,
    statusMessage,
    statusTone = 'info',
    onSectionChange,
    onSelectOrder,
    onRetryProfile,
    onRetryAddresses,
    onClearStatus,
    onSaveProfile,
    onSaveAddress,
    onSetDefaultAddress,
    onDeleteAddress,
    onOpenBag,
    onOpenWishlist,
    onBrowseCatalogue,
    onSignOut,
    onClose,
  } = props

  const [profileDraft, setProfileDraft] = useState<ProfileDraft>({
    firstName: customer.firstName ?? '',
    lastName: customer.lastName ?? '',
  })
  const [profileErrors, setProfileErrors] = useState<ProfileErrors>({})
  const [profileDirty, setProfileDirty] = useState(false)

  const [addressMode, setAddressMode] = useState<'list' | 'form'>('list')
  const [editingAddressId, setEditingAddressId] = useState<string | null>(null)
  const [addressDraft, setAddressDraft] = useState<AddressDraft>(() => emptyAddressDraft(addresses.length === 0))
  const [addressErrors, setAddressErrors] = useState<AddressErrors>({})
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  const cancelDeleteRef = useRef<HTMLButtonElement>(null)
  const removeButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const restoreDeleteFocusId = useRef<string | null>(null)

  useEffect(() => {
    if (confirmDeleteId) {
      cancelDeleteRef.current?.focus({ preventScroll: true })
    } else if (restoreDeleteFocusId.current) {
      const targetId = restoreDeleteFocusId.current
      restoreDeleteFocusId.current = null
      removeButtonRefs.current.get(targetId)?.focus({ preventScroll: true })
    }
  }, [confirmDeleteId])

  const isSigningOut = pendingAction === 'signout' || (busy && pendingAction === null && !previewMode)
  const isSavingProfile = pendingAction === 'profile' || (busy && section === 'profile' && pendingAction === null)
  const isSavingAddress = pendingAction === 'address-create' || pendingAction === 'address-update' || (busy && section === 'addresses' && addressMode === 'form' && pendingAction === null)
  const isDeletingAddress = pendingAction === 'address-delete'
  const isSettingDefault = pendingAction === 'address-default'

  const initial = customerInitial(customer)
  const fullName = customerDisplayName(customer)
  const primaryId = customerPrimaryIdentifier(customer)
  const defaultAddress = addresses.find(item => item.isDefault) ?? null
  const activeOrder = selectedOrderRef ? orders.find(order => order.reference === selectedOrderRef) ?? null : null
  const deletingAddress = confirmDeleteId ? addresses.find(item => item.id === confirmDeleteId) ?? null : null
  const editingAddress = editingAddressId ? addresses.find(item => item.id === editingAddressId) ?? null : null

  const savedFirst = cleanOptionalName(customer.firstName) ?? ''
  const savedLast = cleanOptionalName(customer.lastName) ?? ''
  const displayedFirstName = profileDirty ? profileDraft.firstName : (customer.firstName ?? '')
  const displayedLastName = profileDirty ? profileDraft.lastName : (customer.lastName ?? '')
  const hasProfileChanges =
    normalizeAccountText(displayedFirstName) !== savedFirst ||
    normalizeAccountText(displayedLastName) !== savedLast

  const editingBaseline = editingAddress ? draftFromAddress(editingAddress) : null
  const hasAddressChanges = !editingBaseline || (
    normalizeAccountText(addressDraft.recipientName) !== normalizeAccountText(editingBaseline.recipientName) ||
    normalizeAddressMobileToNational(addressDraft.mobile) !== editingBaseline.mobile ||
    normalizeAccountText(addressDraft.pinCode) !== editingBaseline.pinCode ||
    normalizeAccountText(addressDraft.houseNumber) !== normalizeAccountText(editingBaseline.houseNumber) ||
    normalizeAccountText(addressDraft.street) !== normalizeAccountText(editingBaseline.street) ||
    normalizeAccountText(addressDraft.locality) !== normalizeAccountText(editingBaseline.locality) ||
    normalizeAccountText(addressDraft.landmark) !== normalizeAccountText(editingBaseline.landmark) ||
    normalizeAccountText(addressDraft.city) !== normalizeAccountText(editingBaseline.city) ||
    normalizeAccountText(addressDraft.state) !== normalizeAccountText(editingBaseline.state)
  )

  const profileLoading = !previewMode && profileStatus === 'loading'
  const profileFailed = !previewMode && profileStatus === 'error'
  const addressesLoading = !previewMode && addressesAvailable && addressesStatus === 'loading'
  const addressesFailed = !previewMode && addressesAvailable && addressesStatus === 'error'
  const atAddressLimit = addressesAvailable && addressesStatus === 'ready' && addresses.length >= addressesCountLimit

  function closeDeleteConfirm(restoreFocus = false) {
    if (restoreFocus && confirmDeleteId) {
      restoreDeleteFocusId.current = confirmDeleteId
    } else {
      restoreDeleteFocusId.current = null
    }
    setConfirmDeleteId(null)
  }

  function navigateSection(next: AccountSection) {
    if (busy && next !== section) return
    setAddressMode('list')
    setEditingAddressId(null)
    setAddressErrors({})
    closeDeleteConfirm(false)
    if (next !== 'orders') onSelectOrder(null)
    if (next === 'profile' && !profileDirty) {
      setProfileDraft({ firstName: customer.firstName ?? '', lastName: customer.lastName ?? '' })
      setProfileErrors({})
    }
    onSectionChange(next)
  }

  async function handleProfileSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!profileEditable || busy || profileLoading || profileFailed || !hasProfileChanges) return
    const nextErrors = validateProfileDraft({
      firstName: displayedFirstName,
      lastName: displayedLastName,
    })
    setProfileErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) return
    const result = await onSaveProfile?.({
      firstName: normalizeAccountText(displayedFirstName),
      lastName: normalizeAccountText(displayedLastName),
    })
    if (result !== false) {
      setProfileDirty(false)
    }
  }

  function openNewAddressForm() {
    if (busy || atAddressLimit) return
    onClearStatus?.()
    setEditingAddressId(null)
    setAddressDraft(emptyAddressDraft(addresses.length === 0))
    setAddressErrors({})
    closeDeleteConfirm(false)
    setAddressMode('form')
  }

  function openEditAddressForm(address: SavedAddress) {
    if (busy) return
    onClearStatus?.()
    setEditingAddressId(address.id)
    setAddressDraft(draftFromAddress(address))
    setAddressErrors({})
    closeDeleteConfirm(false)
    setAddressMode('form')
  }

  async function handleAddressSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!addressesEditable || busy) return
    if (editingAddressId && !hasAddressChanges) return
    const nextErrors = validateIndianAddress(addressDraft)
    setAddressErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) return
    const validatedPhone = validateMobileIdentity(addressDraft.mobile)
    const result = await onSaveAddress?.(
      {
        ...addressDraft,
        recipientName: normalizeAccountText(addressDraft.recipientName),
        mobile: validatedPhone.ok ? validatedPhone.nationalDigits : normalizeAccountText(addressDraft.mobile),
        pinCode: normalizeAccountText(addressDraft.pinCode),
        houseNumber: normalizeAccountText(addressDraft.houseNumber),
        street: normalizeAccountText(addressDraft.street),
        locality: normalizeAccountText(addressDraft.locality),
        landmark: normalizeAccountText(addressDraft.landmark),
        city: normalizeAccountText(addressDraft.city),
        state: normalizeAccountText(addressDraft.state),
      },
      editingAddressId,
    )
    if (result !== false) {
      setAddressMode('list')
      setEditingAddressId(null)
      setAddressErrors({})
      titleRef?.current?.focus({ preventScroll: true })
    }
  }

  async function handleConfirmDelete(id: string) {
    if (busy) return
    const result = await onDeleteAddress?.(id)
    if (result !== false) {
      closeDeleteConfirm(false)
      titleRef?.current?.focus({ preventScroll: true })
    }
  }

  const stageKey = section === 'orders' && activeOrder
    ? `order-${activeOrder.reference}`
    : section === 'addresses' && addressMode === 'form'
      ? `addr-form-${editingAddressId ?? 'new'}`
      : section

  const addressErrorCount = Object.values(addressErrors).filter(Boolean).length

  const statusRole = statusTone === 'warning' ? 'alert' : 'status'
  const showSecurityUnavailable = !previewMode && !profileLoading && customer.hasPassword === undefined
  const activeOrders = ordersAvailable ? orders : []
  const activeAddresses = addressesAvailable ? addresses : []
  const isFirstAddressCreate = !editingAddressId && activeAddresses.length === 0

  return (
    <div
      className="acct-shell"
      role={isModalDialog ? 'dialog' : undefined}
      aria-modal={isModalDialog ? 'true' : undefined}
      aria-labelledby={isModalDialog ? titleId : undefined}
    >
      {onClose && (
        <button
          type="button"
          className="acct-close"
          aria-label="Close account"
          onClick={onClose}
        >
          ×
        </button>
      )}
      <aside className="acct-rail" aria-label="Account navigation">
        <div className="acct-rail-brand">
          <span>MallVerse</span>
          <small>Private Account</small>
        </div>

        <div className="acct-rail-identity">
          <div className="acct-avatar" aria-hidden="true">
            {initial ?? <AvatarGlyph />}
          </div>
          <div className="acct-rail-meta">
            <strong>{fullName ?? 'Your account'}</strong>
            <span className="acct-tabular">{primaryId}</span>
          </div>
        </div>

        <nav aria-label="Account sections" className="acct-nav">
          {ACCOUNT_SECTIONS.map(item => (
            <button
              key={item.id}
              type="button"
              className="acct-nav-btn"
              aria-current={section === item.id ? 'page' : undefined}
              onClick={() => navigateSection(item.id)}
            >
              <span className="acct-nav-full">{item.label}</span>
              <span className="acct-nav-short">{item.shortLabel}</span>
            </button>
          ))}
        </nav>

        <div className="acct-rail-foot">
          <button
            type="button"
            className="acct-rail-signout"
            disabled={busy}
            onClick={onSignOut}
          >
            {isSigningOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </aside>

      <div className="acct-main">
        <div key={stageKey} className="acct-stage">
          {section === 'overview' && (
            <section className="acct-section" aria-labelledby={titleId}>
              <div className="acct-eyebrow">Private account</div>
              <h2 ref={titleRef} id={titleId} tabIndex={-1} className="acct-heading">
                {profileLoading ? 'Welcome back' : welcomeHeading(customer)}
              </h2>
              <p className="acct-lead acct-tabular">
                {primaryId}
              </p>

              {statusMessage && (
                <p className="acct-notice" role={statusRole} data-tone={statusTone}>
                  {statusMessage}
                </p>
              )}

              <div className="acct-index" role="list">
                <button
                  type="button"
                  role="listitem"
                  className="acct-index-row"
                  onClick={() => navigateSection('profile')}
                >
                  <div>
                    <span className="acct-index-label">Personal details</span>
                    <span className="acct-index-value">
                      {profileLoading ? (
                        <span className="acct-skeleton acct-skeleton-inline" aria-label="Loading personal details" />
                      ) : profileFailed ? (
                        'Details unavailable'
                      ) : (
                        fullName ?? (profileEditable ? 'Name not added' : 'Name not available yet')
                      )}
                    </span>
                  </div>
                  <span className="acct-index-action">{profileEditable ? 'Manage' : 'View'} <span aria-hidden="true">→</span></span>
                </button>

                <button
                  type="button"
                  role="listitem"
                  className="acct-index-row"
                  onClick={() => navigateSection('orders')}
                >
                  <div>
                    <span className="acct-index-label">My orders</span>
                    <span className="acct-index-value">
                      {!ordersAvailable
                        ? 'Order history unavailable'
                        : activeOrders.length === 0
                          ? 'No orders yet'
                          : `${activeOrders.length} ${activeOrders.length === 1 ? 'order' : 'orders'} in view`}
                    </span>
                  </div>
                  <span className="acct-index-action">{ordersAvailable ? 'View' : 'Details'} <span aria-hidden="true">→</span></span>
                </button>

                <button
                  type="button"
                  role="listitem"
                  className="acct-index-row"
                  onClick={() => navigateSection('addresses')}
                >
                  <div>
                    <span className="acct-index-label">Saved addresses</span>
                    <span className="acct-index-value">
                      {!addressesAvailable ? (
                        'Addresses unavailable'
                      ) : addressesLoading ? (
                        <span className="acct-skeleton acct-skeleton-inline" aria-label="Loading saved addresses" />
                      ) : addressesFailed ? (
                        'Addresses unavailable'
                      ) : defaultAddress ? (
                        `${defaultAddress.city}, ${defaultAddress.pinCode}`
                      ) : (
                        'No addresses saved'
                      )}
                    </span>
                  </div>
                  <span className="acct-index-action">{addressesAvailable ? 'Manage' : 'Details'} <span aria-hidden="true">→</span></span>
                </button>

                <button
                  type="button"
                  role="listitem"
                  className="acct-index-row"
                  onClick={() => navigateSection('security')}
                >
                  <div>
                    <span className="acct-index-label">Account &amp; security</span>
                    <span className="acct-index-value">
                      {customer.email && customer.maskedPhone
                        ? 'Email & mobile on file'
                        : customer.email
                          ? 'Email sign-in identity'
                          : customer.maskedPhone
                            ? 'Mobile sign-in identity'
                            : 'Sign-in settings'}
                    </span>
                  </div>
                  <span className="acct-index-action">Review <span aria-hidden="true">→</span></span>
                </button>
              </div>

              {shoppingSummary && (
                <div className="acct-browser-strip">
                  <div className="acct-browser-copy">
                    <span className="acct-index-label">
                      {shoppingSummary.syncMode === 'synced'
                        ? 'Saved to your account'
                        : shoppingSummary.syncMode === 'syncing' || shoppingSummary.syncMode === 'unavailable'
                          ? 'Your account'
                          : 'On this browser'}
                    </span>
                    <p>
                      {shoppingSummary.syncMode === 'synced'
                        ? 'Your bag and wishlist stay in sync across your devices.'
                        : shoppingSummary.syncMode === 'syncing'
                          ? 'Syncing your bag and wishlist…'
                          : shoppingSummary.syncMode === 'unavailable'
                            ? 'Your bag and wishlist couldn’t be loaded right now.'
                            : 'Your bag and wishlist stay local to this browser and are not synced to your account.'}
                    </p>
                  </div>
                  <div className="acct-browser-actions">
                    <button type="button" className="acct-pill-ghost" onClick={onOpenBag}>
                      <BagOutlineIcon />
                      <span>Bag ({shoppingSummary.bagCount === null ? '—' : formatShoppingCount(shoppingSummary.bagCount)})</span>
                    </button>
                    <button type="button" className="acct-pill-ghost" onClick={onOpenWishlist}>
                      <HeartOutlineIcon />
                      <span>Wishlist ({shoppingSummary.wishlistCount === null ? '—' : formatShoppingCount(shoppingSummary.wishlistCount)})</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="acct-mobile-signout">
                <button type="button" className="acct-link-muted" disabled={busy} onClick={onSignOut}>
                  {isSigningOut ? 'Signing out…' : 'Sign out'}
                </button>
              </div>
            </section>
          )}

          {section === 'profile' && (
            <section className="acct-section" aria-labelledby={titleId}>
              <div className="acct-eyebrow">Profile</div>
              <h2 ref={titleRef} id={titleId} tabIndex={-1} className="acct-heading">
                Personal details
              </h2>
              <p className="acct-lead">
                {previewMode
                  ? 'Changes here apply only inside this isolated preview.'
                  : profileEditable
                    ? 'Update how MallVerse welcomes you. Sign-in details remain read-only.'
                    : 'Profile editing is not yet available. Only identity details confirmed by your session are shown below.'}
              </p>

              {statusMessage && (
                <p className="acct-notice" role={statusRole} data-tone={statusTone}>
                  {statusMessage}
                </p>
              )}

              {profileEditable && profileLoading ? (
                <div className="acct-form" aria-busy="true">
                  <p className="acct-sr-only" role="status">Loading personal details…</p>
                  <div className="acct-form-grid">
                    <div className="acct-field">
                      <span className="acct-skeleton acct-skeleton-label" aria-hidden="true" />
                      <span className="acct-skeleton acct-skeleton-input" aria-hidden="true" />
                    </div>
                    <div className="acct-field">
                      <span className="acct-skeleton acct-skeleton-label" aria-hidden="true" />
                      <span className="acct-skeleton acct-skeleton-input" aria-hidden="true" />
                    </div>
                  </div>
                  <div className="acct-readonly-block">
                    <div className="acct-readonly-row">
                      <div>
                        <span className="acct-index-label">Email address</span>
                        <strong className="acct-tabular">{customer.email ?? 'No email address on file'}</strong>
                      </div>
                      {customer.email && <span className="acct-skeleton acct-skeleton-tag" aria-hidden="true" />}
                    </div>
                    <div className="acct-readonly-row">
                      <div>
                        <span className="acct-index-label">Mobile number</span>
                        <strong className="acct-tabular">{customer.maskedPhone ?? 'No mobile number on file'}</strong>
                      </div>
                      {customer.maskedPhone && <span className="acct-skeleton acct-skeleton-tag" aria-hidden="true" />}
                    </div>
                  </div>
                </div>
              ) : profileEditable && profileFailed ? (
                <div className="acct-form">
                  <div className="acct-notice acct-notice-action" role="alert" data-tone="warning">
                    <span>{profileError ?? 'Your personal details are temporarily unavailable. Please try again shortly.'}</span>
                    {onRetryProfile && (
                      <button type="button" className="acct-pill-ghost" onClick={onRetryProfile}>
                        Try again
                      </button>
                    )}
                  </div>
                  <div className="acct-readonly-block">
                    <div className="acct-readonly-row">
                      <div>
                        <span className="acct-index-label">Email address</span>
                        <strong className="acct-tabular">{customer.email ?? 'No email address on file'}</strong>
                      </div>
                    </div>
                    <div className="acct-readonly-row">
                      <div>
                        <span className="acct-index-label">Mobile number</span>
                        <strong className="acct-tabular">{customer.maskedPhone ?? 'No mobile number on file'}</strong>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <form className="acct-form" noValidate aria-busy={isSavingProfile} onSubmit={event => { void handleProfileSubmit(event) }}>
                  <div className="acct-form-grid">
                    <div className="acct-field">
                      <label htmlFor="acct-first-name">First name</label>
                      <input
                        id="acct-first-name"
                        type="text"
                        autoComplete="given-name"
                        placeholder={profileEditable ? 'Add first name' : 'Not available yet'}
                        value={displayedFirstName}
                        readOnly={!profileEditable || busy}
                        aria-invalid={!!profileErrors.firstName || undefined}
                        aria-describedby={profileErrors.firstName ? 'acct-first-name-err' : undefined}
                        onChange={event => {
                          const nextValue = event.currentTarget.value
                          setProfileDirty(true)
                          setProfileDraft(prev => ({
                            firstName: nextValue,
                            lastName: profileDirty ? prev.lastName : (customer.lastName ?? ''),
                          }))
                          setProfileErrors(prev => ({ ...prev, firstName: undefined }))
                        }}
                      />
                      {profileErrors.firstName && (
                        <span id="acct-first-name-err" className="acct-field-error" role="alert">
                          {profileErrors.firstName}
                        </span>
                      )}
                    </div>

                    <div className="acct-field">
                      <label htmlFor="acct-last-name">Last name</label>
                      <input
                        id="acct-last-name"
                        type="text"
                        autoComplete="family-name"
                        placeholder={profileEditable ? 'Add last name' : 'Not available yet'}
                        value={displayedLastName}
                        readOnly={!profileEditable || busy}
                        aria-invalid={!!profileErrors.lastName || undefined}
                        aria-describedby={profileErrors.lastName ? 'acct-last-name-err' : undefined}
                        onChange={event => {
                          const nextValue = event.currentTarget.value
                          setProfileDirty(true)
                          setProfileDraft(prev => ({
                            firstName: profileDirty ? prev.firstName : (customer.firstName ?? ''),
                            lastName: nextValue,
                          }))
                          setProfileErrors(prev => ({ ...prev, lastName: undefined }))
                        }}
                      />
                      {profileErrors.lastName && (
                        <span id="acct-last-name-err" className="acct-field-error" role="alert">
                          {profileErrors.lastName}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="acct-readonly-block">
                    <div className="acct-readonly-row">
                      <div>
                        <span className="acct-index-label">Email address</span>
                        <strong className="acct-tabular">
                          {customer.email ?? 'No email address on file'}
                        </strong>
                      </div>
                      {customer.email && (
                        <VerificationTag state={customer.emailVerification} channel="email" />
                      )}
                    </div>

                    <div className="acct-readonly-row">
                      <div>
                        <span className="acct-index-label">Mobile number</span>
                        <strong className="acct-tabular">
                          {customer.maskedPhone ?? 'No mobile number on file'}
                        </strong>
                      </div>
                      {customer.maskedPhone && (
                        <VerificationTag state={customer.phoneVerification} channel="mobile" />
                      )}
                    </div>
                  </div>

                  <div className="acct-form-actions">
                    {profileEditable ? (
                      <>
                        <button
                          type="submit"
                          className="acct-pill-primary"
                          disabled={busy || !hasProfileChanges}
                          aria-busy={isSavingProfile || undefined}
                        >
                          {isSavingProfile ? (
                            <span className="acct-btn-inner">
                              <span className="acct-spinner acct-spinner-dark" aria-hidden="true" />
                              Saving…
                            </span>
                          ) : previewMode ? 'Save preview changes' : 'Save changes'}
                        </button>
                        {hasProfileChanges && !busy && (
                          <button
                            type="button"
                            className="acct-link-muted"
                            onClick={() => {
                              setProfileDirty(false)
                              setProfileDraft({ firstName: customer.firstName ?? '', lastName: customer.lastName ?? '' })
                              setProfileErrors({})
                            }}
                          >
                            Reset
                          </button>
                        )}
                      </>
                    ) : (
                      <span className="acct-caption">
                        Contact changes and profile updates will appear here once supported.
                      </span>
                    )}
                  </div>
                </form>
              )}
            </section>
          )}

          {section === 'orders' && !ordersAvailable && (
            <section className="acct-section" aria-labelledby={titleId}>
              <div className="acct-eyebrow">History</div>
              <h2 ref={titleRef} id={titleId} tabIndex={-1} className="acct-heading">
                My orders
              </h2>
              {statusMessage && (
                <p className="acct-notice" role={statusRole} data-tone={statusTone}>
                  {statusMessage}
                </p>
              )}
              <div className="acct-empty">
                <div className="acct-empty-icon"><OrderBoxIcon /></div>
                <h3>Order history isn’t available yet</h3>
                <p>MallVerse order services are not connected right now, so we cannot confirm or display past orders.</p>
                {onBrowseCatalogue && (
                  <button type="button" className="acct-pill-primary" onClick={onBrowseCatalogue}>
                    Browse the boutique
                  </button>
                )}
              </div>
            </section>
          )}

          {section === 'orders' && ordersAvailable && !activeOrder && (
            <section className="acct-section" aria-labelledby={titleId}>
              <div className="acct-eyebrow">History</div>
              <h2 ref={titleRef} id={titleId} tabIndex={-1} className="acct-heading">
                My orders
              </h2>
              {previewMode && (
                <p className="acct-lead">
                  {activeOrders.length === 0
                    ? 'Empty order history preview.'
                    : 'Synthetic orders for visual review. No live order service is connected.'}
                </p>
              )}

              {activeOrders.length === 0 ? (
                <div className="acct-empty">
                  <div className="acct-empty-icon"><OrderBoxIcon /></div>
                  <h3>No orders yet</h3>
                  <p>Completed purchases will appear here with delivery updates and itemized receipts.</p>
                  {onBrowseCatalogue && (
                    <button type="button" className="acct-pill-primary" onClick={onBrowseCatalogue}>
                      Browse the boutique
                    </button>
                  )}
                </div>
              ) : (
                <ul className="acct-order-list" aria-label="Order history">
                  {orders.map(order => {
                    const leadItem = order.items[0]
                    const units = totalOrderUnits(order)
                    return (
                      <li key={order.reference} className="acct-order-row">
                        <div className="acct-order-thumb" aria-hidden="true">
                          {leadItem?.thumbnailUrl ? (
                            <img src={leadItem.thumbnailUrl} alt="" />
                          ) : (
                            <OrderBoxIcon />
                          )}
                        </div>
                        <div className="acct-order-body">
                          <div className="acct-order-top">
                            <strong className="acct-order-ref acct-tabular">{order.reference}</strong>
                            <StatusPill status={order.status} />
                          </div>
                          <div className="acct-order-title">
                            {leadItem?.name}
                            {order.items.length > 1 && ` + ${order.items.length - 1} more`}
                          </div>
                          <div className="acct-order-meta">
                            <span>{formatOrderDate(order.placedAtIso)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{units} {units === 1 ? 'item' : 'items'}</span>
                            <span aria-hidden="true">·</span>
                            <span className="acct-order-total acct-tabular">{formatInrMinor(order.totalMinor)}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="acct-order-open"
                          onClick={() => onSelectOrder(order.reference)}
                        >
                          View details <span aria-hidden="true">→</span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          )}

          {section === 'orders' && ordersAvailable && activeOrder && (
            <section className="acct-section" aria-labelledby={titleId}>
              <button
                type="button"
                className="acct-back-link"
                onClick={() => onSelectOrder(null)}
              >
                <span aria-hidden="true">←</span> Back to my orders
              </button>

              <div className="acct-detail-head">
                <div>
                  <div className="acct-eyebrow">Order summary</div>
                  <h2 ref={titleRef} id={titleId} tabIndex={-1} className="acct-heading acct-tabular">
                    {activeOrder.reference}
                  </h2>
                  <p className="acct-lead">Placed on {formatOrderDate(activeOrder.placedAtIso)}</p>
                </div>
                <StatusPill status={activeOrder.status} />
              </div>

              {activeOrder.status !== 'cancelled' ? (
                <ol className="acct-progress" aria-label="Order progress">
                  {ORDER_PROGRESS_STEPS.map((step, index) => {
                    const currentIndex = orderProgressIndex(activeOrder.status)
                    const state = index < currentIndex ? 'done' : index === currentIndex ? 'current' : 'upcoming'
                    return (
                      <li key={step} data-state={state}>
                        <span className="acct-progress-dot" aria-hidden="true" />
                        <span>{orderStatusMeta(step).label}</span>
                      </li>
                    )
                  })}
                </ol>
              ) : (
                <p className="acct-notice" data-tone="info">
                  This order is cancelled. Live refund and support actions are not connected in this preview.
                </p>
              )}

              <ul className="acct-detail-items" aria-label="Items in this order">
                {activeOrder.items.map(item => (
                  <li key={`${item.code}-${item.variantLabel}`} className="acct-detail-item">
                    <div className="acct-detail-thumb" aria-hidden="true">
                      {item.thumbnailUrl ? <img src={item.thumbnailUrl} alt="" /> : <OrderBoxIcon />}
                    </div>
                    <div className="acct-detail-info">
                      <strong>{item.name}</strong>
                      <span>{item.variantLabel}</span>
                      <span className="acct-tabular">Qty {item.quantity} × {formatInrMinor(item.unitPriceMinor)}</span>
                    </div>
                    <div className="acct-detail-line-total acct-tabular">
                      {formatInrMinor(item.unitPriceMinor * item.quantity)}
                    </div>
                  </li>
                ))}
              </ul>

              <div className="acct-detail-grid">
                <div className="acct-detail-col">
                  <span className="acct-index-label">Delivery summary</span>
                  <strong>{activeOrder.delivery.recipientName}</strong>
                  <p>
                    {activeOrder.delivery.line1}<br />
                    {activeOrder.delivery.city}, {activeOrder.delivery.state} {activeOrder.delivery.pinCode}<br />
                    {activeOrder.delivery.country}<br />
                    <span className="acct-tabular">{activeOrder.delivery.maskedPhone}</span>
                  </p>
                </div>

                <div className="acct-detail-col acct-totals">
                  <span className="acct-index-label">Payment summary</span>
                  <div>
                    <span>Subtotal</span>
                    <span className="acct-tabular">{formatInrMinor(activeOrder.subtotalMinor)}</span>
                  </div>
                  <div>
                    <span>Delivery</span>
                    <span className="acct-tabular">
                      {activeOrder.shippingMinor === 0 ? 'Complimentary' : formatInrMinor(activeOrder.shippingMinor)}
                    </span>
                  </div>
                  <div className="acct-totals-grand">
                    <span>Total</span>
                    <strong className="acct-tabular">{formatInrMinor(activeOrder.totalMinor)}</strong>
                  </div>
                </div>
              </div>

              <p className="acct-caption">
                Tracking links, cancellations, and returns will become available once live order services are connected.
              </p>
            </section>
          )}

          {section === 'addresses' && !addressesAvailable && (
            <section className="acct-section" aria-labelledby={titleId}>
              <div className="acct-eyebrow">Delivery</div>
              <h2 ref={titleRef} id={titleId} tabIndex={-1} className="acct-heading">
                Saved addresses
              </h2>
              {statusMessage && (
                <p className="acct-notice" role={statusRole} data-tone={statusTone}>
                  {statusMessage}
                </p>
              )}
              <div className="acct-empty">
                <div className="acct-empty-icon"><PinIcon /></div>
                <h3>Saved addresses aren’t available yet</h3>
                <p>Address management is not connected right now. Delivery addresses cannot be saved or viewed here yet.</p>
              </div>
            </section>
          )}

          {section === 'addresses' && addressesAvailable && addressMode === 'list' && (
            <section className="acct-section" aria-labelledby={titleId}>
              <div className="acct-section-head">
                <div>
                  <div className="acct-eyebrow">Delivery</div>
                  <h2 ref={titleRef} id={titleId} tabIndex={-1} className="acct-heading">
                    Saved addresses
                  </h2>
                </div>
                {addressesEditable && !addressesLoading && activeAddresses.length > 0 && (
                  <button
                    type="button"
                    className="acct-pill-primary acct-head-cta"
                    disabled={busy || atAddressLimit || addressesFailed}
                    onClick={openNewAddressForm}
                  >
                    Add address
                  </button>
                )}
              </div>

              {!previewMode && addressesEditable && addressesStatus === 'ready' && activeAddresses.length > 0 && (
                <p className="acct-count-note acct-tabular">
                  {atAddressLimit
                    ? `You have reached the limit of ${addressesCountLimit} saved addresses. Remove one to add another.`
                    : `${activeAddresses.length} of ${addressesCountLimit} saved addresses`}
                </p>
              )}

              {statusMessage && (
                <p className="acct-notice" role={statusRole} data-tone={statusTone}>
                  {statusMessage}
                </p>
              )}

              {!addressesEditable && (
                <p className="acct-lead">
                  Saved address management is not yet connected to the MallVerse backend.
                </p>
              )}

              {addressesFailed && activeAddresses.length > 0 && (
                <div className="acct-notice acct-notice-action" role="alert" data-tone="warning">
                  <span>{addressesError ?? 'Saved addresses are temporarily unavailable. Please try again shortly.'}</span>
                  {onRetryAddresses && (
                    <button type="button" className="acct-pill-ghost" onClick={onRetryAddresses}>
                      Try again
                    </button>
                  )}
                </div>
              )}

              {deletingAddress && (
                <div
                  className="acct-confirm"
                  role="alertdialog"
                  aria-labelledby="acct-confirm-title"
                  onKeyDown={event => {
                    if (event.key === 'Escape' && !busy) {
                      event.preventDefault()
                      event.stopPropagation()
                      closeDeleteConfirm(true)
                    }
                  }}
                >
                  <p id="acct-confirm-title">
                    Remove delivery address for <strong>{deletingAddress.recipientName}</strong> ({formatAddressSummary(deletingAddress)})?
                  </p>
                  {deletingAddress.isDefault && activeAddresses.length > 1 && (
                    <p className="acct-confirm-sub">
                      MallVerse will assign your next default delivery address automatically.
                    </p>
                  )}
                  <div className="acct-confirm-actions">
                    <button
                      type="button"
                      className="acct-pill-danger"
                      disabled={busy}
                      aria-busy={(isDeletingAddress && mutatingAddressId === deletingAddress.id) || undefined}
                      onClick={() => { void handleConfirmDelete(deletingAddress.id) }}
                    >
                      {isDeletingAddress && mutatingAddressId === deletingAddress.id ? (
                        <span className="acct-btn-inner">
                          <span className="acct-spinner" aria-hidden="true" />
                          Removing…
                        </span>
                      ) : 'Remove address'}
                    </button>
                    <button
                      ref={cancelDeleteRef}
                      type="button"
                      className="acct-pill-ghost"
                      disabled={busy}
                      onClick={() => closeDeleteConfirm(true)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {addressesLoading ? (
                <div className="acct-address-list" aria-busy="true">
                  <p className="acct-sr-only" role="status">Loading saved addresses…</p>
                  {[0, 1].map(item => (
                    <div key={item} className="acct-address-row" aria-hidden="true">
                      <div className="acct-skeleton-stack">
                        <span className="acct-skeleton acct-skeleton-title" />
                        <span className="acct-skeleton acct-skeleton-line" />
                        <span className="acct-skeleton acct-skeleton-line-short" />
                      </div>
                      <span className="acct-skeleton acct-skeleton-actions" />
                    </div>
                  ))}
                </div>
              ) : addressesFailed && activeAddresses.length === 0 ? (
                <div className="acct-empty" role="alert">
                  <div className="acct-empty-icon"><PinIcon /></div>
                  <h3>Couldn’t load saved addresses</h3>
                  <p>{addressesError ?? 'Saved addresses are temporarily unavailable. Please try again shortly.'}</p>
                  {onRetryAddresses && (
                    <button type="button" className="acct-pill-primary" onClick={onRetryAddresses}>
                      Try again
                    </button>
                  )}
                </div>
              ) : activeAddresses.length === 0 ? (
                <div className="acct-empty">
                  <div className="acct-empty-icon"><PinIcon /></div>
                  <h3>No saved addresses</h3>
                  <p>Add an Indian delivery address for a smoother future checkout experience.</p>
                  {addressesEditable && (
                    <button type="button" className="acct-pill-primary" disabled={busy} onClick={openNewAddressForm}>
                      Add your first address
                    </button>
                  )}
                </div>
              ) : (
                <ul className="acct-address-list" aria-label="Saved delivery addresses">
                  {addresses.map(address => {
                    const rowBusy = mutatingAddressId === address.id
                    return (
                      <li key={address.id} className="acct-address-row">
                        <div className="acct-address-main">
                          <div className="acct-address-top">
                            <strong>{address.recipientName}</strong>
                            {address.isDefault && (
                              <span className="acct-default-tag">
                                <span aria-hidden="true">◆</span> Default
                              </span>
                            )}
                          </div>
                          <p className="acct-address-lines">
                            {address.houseNumber}, {address.street}<br />
                            {address.locality}{address.landmark ? `, near ${address.landmark}` : ''}<br />
                            {address.city}, {address.state} {address.pinCode}<br />
                            {address.country} · <span className="acct-tabular">{address.maskedMobile}</span>
                          </p>
                        </div>
                        {addressesEditable && (
                          <div className="acct-address-actions">
                            <button
                              type="button"
                              className="acct-link-gold"
                              disabled={busy || addressesFailed}
                              onClick={() => openEditAddressForm(address)}
                            >
                              Edit
                            </button>
                            {!address.isDefault && (
                              <button
                                type="button"
                                className="acct-link-muted"
                                disabled={busy || addressesFailed}
                                aria-busy={(isSettingDefault && rowBusy) || undefined}
                                onClick={() => { void onSetDefaultAddress?.(address.id) }}
                              >
                                {isSettingDefault && rowBusy ? 'Setting…' : 'Set as default'}
                              </button>
                            )}
                            <button
                              ref={node => {
                                if (node) removeButtonRefs.current.set(address.id, node)
                                else removeButtonRefs.current.delete(address.id)
                              }}
                              type="button"
                              className="acct-link-muted"
                              disabled={busy || addressesFailed}
                              onClick={() => {
                                onClearStatus?.()
                                setConfirmDeleteId(address.id)
                              }}
                            >
                              {isDeletingAddress && rowBusy ? 'Removing…' : 'Remove'}
                            </button>
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          )}

          {section === 'addresses' && addressesAvailable && addressMode === 'form' && (
            <section className="acct-section" aria-labelledby={titleId}>
              <button
                type="button"
                className="acct-back-link"
                disabled={isSavingAddress}
                onClick={() => {
                  onClearStatus?.()
                  setAddressMode('list')
                  setEditingAddressId(null)
                  setAddressErrors({})
                }}
              >
                <span aria-hidden="true">←</span> Back to saved addresses
              </button>

              <div className="acct-eyebrow">{editingAddressId ? 'Edit address' : 'New address'}</div>
              <h2 ref={titleRef} id={titleId} tabIndex={-1} className="acct-heading">
                {editingAddressId ? 'Update delivery address' : 'Add delivery address'}
              </h2>
              {previewMode && (
                <p className="acct-lead">
                  Changes stay inside this isolated preview and are not saved to any server.
                </p>
              )}

              {statusMessage && (
                <p className="acct-notice" role={statusRole} data-tone={statusTone}>
                  {statusMessage}
                </p>
              )}

              {addressErrorCount > 0 && (
                <p className="acct-notice" role="alert" data-tone="warning">
                  Please check {addressErrorCount === 1 ? 'the highlighted field' : `the ${addressErrorCount} highlighted fields`} below.
                </p>
              )}

              <form className="acct-form" noValidate aria-busy={isSavingAddress} onSubmit={event => { void handleAddressSubmit(event) }}>
                <div className="acct-form-grid">
                  <div className="acct-field">
                    <label htmlFor="addr-recipient">Recipient name</label>
                    <input
                      id="addr-recipient"
                      type="text"
                      autoComplete="name"
                      disabled={isSavingAddress}
                      value={addressDraft.recipientName}
                      aria-invalid={!!addressErrors.recipientName || undefined}
                      aria-describedby={addressErrors.recipientName ? 'addr-recipient-err' : undefined}
                      onChange={event => {
                        const value = event.currentTarget.value
                        setAddressDraft(prev => ({ ...prev, recipientName: value }))
                        setAddressErrors(prev => ({ ...prev, recipientName: undefined }))
                      }}
                    />
                    {addressErrors.recipientName && (
                      <span id="addr-recipient-err" className="acct-field-error" role="alert">
                        {addressErrors.recipientName}
                      </span>
                    )}
                  </div>

                  <div className="acct-field">
                    <label htmlFor="addr-mobile">Delivery mobile number</label>
                    <div className="acct-phone-wrap" data-invalid={!!addressErrors.mobile || false}>
                      <span className="acct-phone-prefix">IN +91</span>
                      <input
                        id="addr-mobile"
                        type="tel"
                        inputMode="numeric"
                        autoComplete="tel-national"
                        placeholder="98765 43210"
                        maxLength={16}
                        disabled={isSavingAddress}
                        value={formatNationalMobileDisplay(addressDraft.mobile)}
                        aria-invalid={!!addressErrors.mobile || undefined}
                        aria-describedby={addressErrors.mobile ? 'addr-mobile-err' : undefined}
                        onChange={event => {
                          const raw = event.currentTarget.value
                          const checked = validateMobileIdentity(raw)
                          setAddressDraft(prev => ({ ...prev, mobile: checked.ok ? checked.nationalDigits : raw }))
                          setAddressErrors(prev => ({ ...prev, mobile: undefined }))
                        }}
                      />
                    </div>
                    {addressErrors.mobile && (
                      <span id="addr-mobile-err" className="acct-field-error" role="alert">
                        {addressErrors.mobile}
                      </span>
                    )}
                  </div>

                  <div className="acct-field">
                    <label htmlFor="addr-pin">PIN code</label>
                    <input
                      id="addr-pin"
                      type="text"
                      inputMode="numeric"
                      autoComplete="postal-code"
                      placeholder="400001"
                      maxLength={6}
                      disabled={isSavingAddress}
                      value={addressDraft.pinCode}
                      aria-invalid={!!addressErrors.pinCode || undefined}
                      aria-describedby={addressErrors.pinCode ? 'addr-pin-err' : undefined}
                      onChange={event => {
                        const value = event.currentTarget.value.replace(/[^\d]/g, '').slice(0, 6)
                        setAddressDraft(prev => ({ ...prev, pinCode: value }))
                        setAddressErrors(prev => ({ ...prev, pinCode: undefined }))
                      }}
                    />
                    {addressErrors.pinCode && (
                      <span id="addr-pin-err" className="acct-field-error" role="alert">
                        {addressErrors.pinCode}
                      </span>
                    )}
                  </div>

                  <div className="acct-field">
                    <label htmlFor="addr-house">House or flat number</label>
                    <input
                      id="addr-house"
                      type="text"
                      autoComplete="address-line1"
                      disabled={isSavingAddress}
                      value={addressDraft.houseNumber}
                      aria-invalid={!!addressErrors.houseNumber || undefined}
                      aria-describedby={addressErrors.houseNumber ? 'addr-house-err' : undefined}
                      onChange={event => {
                        const value = event.currentTarget.value
                        setAddressDraft(prev => ({ ...prev, houseNumber: value }))
                        setAddressErrors(prev => ({ ...prev, houseNumber: undefined }))
                      }}
                    />
                    {addressErrors.houseNumber && (
                      <span id="addr-house-err" className="acct-field-error" role="alert">
                        {addressErrors.houseNumber}
                      </span>
                    )}
                  </div>

                  <div className="acct-field acct-span-2">
                    <label htmlFor="addr-street">Building or street</label>
                    <input
                      id="addr-street"
                      type="text"
                      autoComplete="address-line2"
                      disabled={isSavingAddress}
                      value={addressDraft.street}
                      aria-invalid={!!addressErrors.street || undefined}
                      aria-describedby={addressErrors.street ? 'addr-street-err' : undefined}
                      onChange={event => {
                        const value = event.currentTarget.value
                        setAddressDraft(prev => ({ ...prev, street: value }))
                        setAddressErrors(prev => ({ ...prev, street: undefined }))
                      }}
                    />
                    {addressErrors.street && (
                      <span id="addr-street-err" className="acct-field-error" role="alert">
                        {addressErrors.street}
                      </span>
                    )}
                  </div>

                  <div className="acct-field">
                    <label htmlFor="addr-locality">Locality</label>
                    <input
                      id="addr-locality"
                      type="text"
                      disabled={isSavingAddress}
                      value={addressDraft.locality}
                      aria-invalid={!!addressErrors.locality || undefined}
                      aria-describedby={addressErrors.locality ? 'addr-locality-err' : undefined}
                      onChange={event => {
                        const value = event.currentTarget.value
                        setAddressDraft(prev => ({ ...prev, locality: value }))
                        setAddressErrors(prev => ({ ...prev, locality: undefined }))
                      }}
                    />
                    {addressErrors.locality && (
                      <span id="addr-locality-err" className="acct-field-error" role="alert">
                        {addressErrors.locality}
                      </span>
                    )}
                  </div>

                  <div className="acct-field">
                    <label htmlFor="addr-landmark">Landmark <span className="acct-optional">(optional)</span></label>
                    <input
                      id="addr-landmark"
                      type="text"
                      disabled={isSavingAddress}
                      value={addressDraft.landmark}
                      aria-invalid={!!addressErrors.landmark || undefined}
                      aria-describedby={addressErrors.landmark ? 'addr-landmark-err' : undefined}
                      onChange={event => {
                        const value = event.currentTarget.value
                        setAddressDraft(prev => ({ ...prev, landmark: value }))
                        setAddressErrors(prev => ({ ...prev, landmark: undefined }))
                      }}
                    />
                    {addressErrors.landmark && (
                      <span id="addr-landmark-err" className="acct-field-error" role="alert">
                        {addressErrors.landmark}
                      </span>
                    )}
                  </div>

                  <div className="acct-field">
                    <label htmlFor="addr-city">City</label>
                    <input
                      id="addr-city"
                      type="text"
                      autoComplete="address-level2"
                      disabled={isSavingAddress}
                      value={addressDraft.city}
                      aria-invalid={!!addressErrors.city || undefined}
                      aria-describedby={addressErrors.city ? 'addr-city-err' : undefined}
                      onChange={event => {
                        const value = event.currentTarget.value
                        setAddressDraft(prev => ({ ...prev, city: value }))
                        setAddressErrors(prev => ({ ...prev, city: undefined }))
                      }}
                    />
                    {addressErrors.city && (
                      <span id="addr-city-err" className="acct-field-error" role="alert">
                        {addressErrors.city}
                      </span>
                    )}
                  </div>

                  <div className="acct-field">
                    <label htmlFor="addr-state">State / UT</label>
                    <select
                      id="addr-state"
                      autoComplete="address-level1"
                      disabled={isSavingAddress}
                      value={addressDraft.state}
                      aria-invalid={!!addressErrors.state || undefined}
                      aria-describedby={addressErrors.state ? 'addr-state-err' : undefined}
                      onChange={event => {
                        const value = event.currentTarget.value
                        setAddressDraft(prev => ({ ...prev, state: value }))
                        setAddressErrors(prev => ({ ...prev, state: undefined }))
                      }}
                    >
                      <option value="">Select state or UT</option>
                      {INDIAN_STATES.map(stateName => (
                        <option key={stateName} value={stateName}>{stateName}</option>
                      ))}
                    </select>
                    {addressErrors.state && (
                      <span id="addr-state-err" className="acct-field-error" role="alert">
                        {addressErrors.state}
                      </span>
                    )}
                  </div>
                </div>

                <div className="acct-default-row">
                  {editingAddressId ? (
                    <span className="acct-default-note">
                      {editingAddress?.isDefault
                        ? 'This is your default delivery address.'
                        : 'Use “Set as default” from your address list to change your default.'}
                    </span>
                  ) : (
                    <label className="acct-checkbox">
                      <input
                        type="checkbox"
                        checked={isFirstAddressCreate ? true : addressDraft.isDefault}
                        disabled={isFirstAddressCreate || isSavingAddress}
                        onChange={event => {
                          const checked = event.currentTarget.checked
                          setAddressDraft(prev => ({ ...prev, isDefault: checked }))
                        }}
                      />
                      <span>
                        {isFirstAddressCreate
                          ? 'Your first address is set as default automatically'
                          : 'Use as my default delivery address'}
                      </span>
                    </label>
                  )}
                  <span className="acct-country-note">Country: India</span>
                </div>

                <div className="acct-form-actions">
                  <button
                    type="submit"
                    className="acct-pill-primary"
                    disabled={busy || (!!editingAddressId && !hasAddressChanges)}
                    aria-busy={isSavingAddress || undefined}
                  >
                    {isSavingAddress ? (
                      <span className="acct-btn-inner">
                        <span className="acct-spinner acct-spinner-dark" aria-hidden="true" />
                        Saving…
                      </span>
                    ) : editingAddressId ? 'Update address' : 'Save address'}
                  </button>
                  <button
                    type="button"
                    className="acct-pill-ghost"
                    disabled={busy}
                    onClick={() => {
                      onClearStatus?.()
                      setAddressMode('list')
                      setEditingAddressId(null)
                      setAddressErrors({})
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            </section>
          )}

          {section === 'security' && (
            <section className="acct-section" aria-labelledby={titleId}>
              <div className="acct-eyebrow">Identity &amp; access</div>
              <h2 ref={titleRef} id={titleId} tabIndex={-1} className="acct-heading">
                Account &amp; security
              </h2>
              <p className="acct-lead">
                {showSecurityUnavailable
                  ? 'Review the sign-in identities confirmed by your session. Self-service verification, linking, and password updates are not available yet.'
                  : 'Review the sign-in identities on your account. Self-service verification, linking, and password updates are planned for a later release.'}
              </p>

              {statusMessage && (
                <p className="acct-notice" role={statusRole} data-tone={statusTone}>
                  {statusMessage}
                </p>
              )}

              {profileFailed && (
                <div className="acct-notice acct-notice-action" role="alert" data-tone="warning">
                  <span>{profileError ?? 'Verification details are temporarily unavailable. Please try again shortly.'}</span>
                  {onRetryProfile && (
                    <button type="button" className="acct-pill-ghost" onClick={onRetryProfile}>
                      Try again
                    </button>
                  )}
                </div>
              )}

              <div className="acct-security-list" aria-busy={profileLoading || undefined}>
                {profileLoading && <p className="acct-sr-only" role="status">Loading security details…</p>}
                <div className="acct-security-row">
                  <div>
                    <span className="acct-index-label">Email address</span>
                    <strong className="acct-tabular">
                      {customer.email ?? 'Not added'}
                    </strong>
                    <p>
                      {customer.email
                        ? profileLoading
                          ? 'Checking verification status…'
                          : verificationDescription(customer.emailVerification, 'email')
                        : 'Email addresses are optional for mobile-only accounts.'}
                    </p>
                  </div>
                  <div className="acct-security-meta">
                    {customer.email ? (
                      profileLoading
                        ? <span className="acct-skeleton acct-skeleton-tag" aria-hidden="true" />
                        : <VerificationTag state={customer.emailVerification} channel="email" />
                    ) : (
                      <span className="acct-caption">Linking unavailable</span>
                    )}
                  </div>
                </div>

                <div className="acct-security-row">
                  <div>
                    <span className="acct-index-label">Mobile number</span>
                    <strong className="acct-tabular">
                      {customer.maskedPhone ?? 'Not added'}
                    </strong>
                    <p>
                      {customer.maskedPhone
                        ? profileLoading
                          ? 'Checking verification status…'
                          : verificationDescription(customer.phoneVerification, 'mobile')
                        : 'Add and verify an Indian (+91) mobile number once OTP services launch.'}
                    </p>
                  </div>
                  <div className="acct-security-meta">
                    {customer.maskedPhone ? (
                      profileLoading
                        ? <span className="acct-skeleton acct-skeleton-tag" aria-hidden="true" />
                        : <VerificationTag state={customer.phoneVerification} channel="mobile" />
                    ) : (
                      <span className="acct-caption">Linking unavailable</span>
                    )}
                  </div>
                </div>

                <div className="acct-security-row">
                  <div>
                    <span className="acct-index-label">Password</span>
                    <strong>
                      {profileLoading ? (
                        <span className="acct-skeleton acct-skeleton-inline" aria-hidden="true" />
                      ) : customer.hasPassword === true ? (
                        'Password sign-in enabled'
                      ) : customer.hasPassword === false ? (
                        'No password set'
                      ) : (
                        'Password status unavailable'
                      )}
                    </strong>
                    <p>
                      {customer.hasPassword === false
                        ? 'No password is set on this account. Password creation and recovery are planned for a later release.'
                        : 'Password changes and recovery are not yet available inside the account portal.'}
                    </p>
                  </div>
                  <div className="acct-security-meta">
                    <span className="acct-caption">Planned</span>
                  </div>
                </div>
              </div>

              <div className="acct-security-foot">
                <button type="button" className="acct-pill-ghost" disabled={busy} onClick={onSignOut}>
                  {isSigningOut ? 'Signing out…' : 'Sign out of this browser'}
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
