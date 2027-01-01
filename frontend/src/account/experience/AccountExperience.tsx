import { useState, type FormEvent, type RefObject } from 'react'
import { formatNationalMobileDisplay, validateMobileIdentity } from '../otp.ts'
import {
  ACCOUNT_SECTIONS,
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
  ordersAvailable?: boolean
  addressesAvailable?: boolean
  addressesEditable?: boolean
  busy?: boolean
  statusMessage?: string
  statusTone?: 'info' | 'warning' | 'success'
  onSectionChange: (section: AccountSection) => void
  onSelectOrder: (reference: string | null) => void
  onSaveProfile?: (draft: ProfileDraft) => void
  onSaveAddress?: (draft: AddressDraft, editingId: string | null) => void
  onSetDefaultAddress?: (id: string) => void
  onDeleteAddress?: (id: string) => void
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
    ordersAvailable = true,
    addressesAvailable = true,
    addressesEditable = false,
    busy = false,
    statusMessage,
    statusTone = 'info',
    onSectionChange,
    onSelectOrder,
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

  const initial = customerInitial(customer)
  const fullName = customerDisplayName(customer)
  const primaryId = customerPrimaryIdentifier(customer)
  const defaultAddress = addresses.find(item => item.isDefault) ?? addresses[0] ?? null
  const activeOrder = selectedOrderRef ? orders.find(order => order.reference === selectedOrderRef) ?? null : null
  const deletingAddress = confirmDeleteId ? addresses.find(item => item.id === confirmDeleteId) ?? null : null

  function navigateSection(next: AccountSection) {
    setAddressMode('list')
    setEditingAddressId(null)
    setAddressErrors({})
    setConfirmDeleteId(null)
    if (next !== 'orders') onSelectOrder(null)
    if (next === 'profile' && !profileDirty) {
      setProfileDraft({ firstName: customer.firstName ?? '', lastName: customer.lastName ?? '' })
      setProfileErrors({})
    }
    onSectionChange(next)
  }

  function handleProfileSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!profileEditable || busy) return
    const nextErrors = validateProfileDraft(profileDraft)
    setProfileErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) return
    setProfileDirty(false)
    onSaveProfile?.({
      firstName: profileDraft.firstName.trim(),
      lastName: profileDraft.lastName.trim(),
    })
  }

  function openNewAddressForm() {
    setEditingAddressId(null)
    setAddressDraft(emptyAddressDraft(addresses.length === 0))
    setAddressErrors({})
    setConfirmDeleteId(null)
    setAddressMode('form')
  }

  function openEditAddressForm(address: SavedAddress) {
    setEditingAddressId(address.id)
    setAddressDraft(draftFromAddress(address))
    setAddressErrors({})
    setConfirmDeleteId(null)
    setAddressMode('form')
  }

  function handleAddressSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!addressesEditable || busy) return
    const nextErrors = validateIndianAddress(addressDraft)
    setAddressErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) return
    const validatedPhone = validateMobileIdentity(addressDraft.mobile)
    onSaveAddress?.(
      {
        ...addressDraft,
        recipientName: addressDraft.recipientName.trim(),
        mobile: validatedPhone.ok ? validatedPhone.nationalDigits : addressDraft.mobile.trim(),
        pinCode: addressDraft.pinCode.trim(),
        houseNumber: addressDraft.houseNumber.trim(),
        street: addressDraft.street.trim(),
        locality: addressDraft.locality.trim(),
        landmark: addressDraft.landmark.trim(),
        city: addressDraft.city.trim(),
        state: addressDraft.state.trim(),
      },
      editingAddressId,
    )
    setAddressMode('list')
    setEditingAddressId(null)
    setAddressErrors({})
  }

  const stageKey = section === 'orders' && activeOrder
    ? `order-${activeOrder.reference}`
    : section === 'addresses' && addressMode === 'form'
      ? `addr-form-${editingAddressId ?? 'new'}`
      : section

  const displayedFirstName = profileDirty ? profileDraft.firstName : (customer.firstName ?? '')
  const displayedLastName = profileDirty ? profileDraft.lastName : (customer.lastName ?? '')
  const addressErrorCount = Object.keys(addressErrors).length

  const statusRole = statusTone === 'warning' ? 'alert' : 'status'
  const showSecurityUnavailable = !previewMode && customer.hasPassword === undefined
  const activeOrders = ordersAvailable ? orders : []
  const activeAddresses = addressesAvailable ? addresses : []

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
            {busy ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </aside>

      <div className="acct-main">
        <div key={stageKey} className="acct-stage">
          {section === 'overview' && (
            <section className="acct-section" aria-labelledby={titleId}>
              <div className="acct-eyebrow">Private account</div>
              <h2 ref={titleRef} id={titleId} tabIndex={-1} className="acct-heading">
                {welcomeHeading(customer)}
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
                      {fullName ?? (profileEditable ? 'Name not added' : 'Name not available yet')}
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
                      {!addressesAvailable
                        ? 'Addresses unavailable'
                        : defaultAddress
                          ? `${defaultAddress.city}, ${defaultAddress.pinCode}`
                          : 'No addresses saved'}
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
                    <span className="acct-index-label">On this browser</span>
                    <p>Your bag and wishlist stay local to this browser and are not synced to your account.</p>
                  </div>
                  <div className="acct-browser-actions">
                    <button type="button" className="acct-pill-ghost" onClick={onOpenBag}>
                      <BagOutlineIcon />
                      <span>Bag ({formatShoppingCount(shoppingSummary.bagCount)})</span>
                    </button>
                    <button type="button" className="acct-pill-ghost" onClick={onOpenWishlist}>
                      <HeartOutlineIcon />
                      <span>Wishlist ({formatShoppingCount(shoppingSummary.wishlistCount)})</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="acct-mobile-signout">
                <button type="button" className="acct-link-muted" disabled={busy} onClick={onSignOut}>
                  {busy ? 'Signing out…' : 'Sign out'}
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
                {profileEditable
                  ? 'Changes here apply only inside this isolated preview.'
                  : 'Profile editing is not yet available. Only identity details confirmed by your session are shown below.'}
              </p>

              {statusMessage && (
                <p className="acct-notice" role={statusRole} data-tone={statusTone}>
                  {statusMessage}
                </p>
              )}

              <form className="acct-form" noValidate aria-busy={busy} onSubmit={handleProfileSubmit}>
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
                        setProfileDirty(true)
                        setProfileDraft(prev => ({
                          firstName: event.currentTarget.value,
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
                        setProfileDirty(true)
                        setProfileDraft(prev => ({
                          firstName: profileDirty ? prev.firstName : (customer.firstName ?? ''),
                          lastName: event.currentTarget.value,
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
                    <button type="submit" className="acct-pill-primary" disabled={busy}>
                      {busy ? 'Saving…' : previewMode ? 'Save preview changes' : 'Save changes'}
                    </button>
                  ) : (
                    <span className="acct-caption">
                      Contact changes and profile updates will appear here once supported.
                    </span>
                  )}
                </div>
              </form>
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
                {addressesEditable && (
                  <button type="button" className="acct-pill-primary acct-head-cta" onClick={openNewAddressForm}>
                    Add address
                  </button>
                )}
              </div>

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

              {deletingAddress && (
                <div className="acct-confirm" role="alertdialog" aria-labelledby="acct-confirm-title">
                  <p id="acct-confirm-title">
                    Remove delivery address for <strong>{deletingAddress.recipientName}</strong> ({formatAddressSummary(deletingAddress)})?
                  </p>
                  <div className="acct-confirm-actions">
                    <button
                      type="button"
                      className="acct-pill-danger"
                      onClick={() => {
                        onDeleteAddress?.(deletingAddress.id)
                        setConfirmDeleteId(null)
                      }}
                    >
                      Remove address
                    </button>
                    <button
                      type="button"
                      className="acct-pill-ghost"
                      onClick={() => setConfirmDeleteId(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {activeAddresses.length === 0 ? (
                <div className="acct-empty">
                  <div className="acct-empty-icon"><PinIcon /></div>
                  <h3>No saved addresses</h3>
                  <p>Add an Indian delivery address for a smoother future checkout experience.</p>
                  {addressesEditable && (
                    <button type="button" className="acct-pill-primary" onClick={openNewAddressForm}>
                      Add your first address
                    </button>
                  )}
                </div>
              ) : (
                <ul className="acct-address-list" aria-label="Saved delivery addresses">
                  {addresses.map(address => (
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
                          <button type="button" className="acct-link-gold" onClick={() => openEditAddressForm(address)}>
                            Edit
                          </button>
                          {!address.isDefault && (
                            <button type="button" className="acct-link-muted" onClick={() => onSetDefaultAddress?.(address.id)}>
                              Set as default
                            </button>
                          )}
                          <button type="button" className="acct-link-muted" onClick={() => setConfirmDeleteId(address.id)}>
                            Remove
                          </button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {section === 'addresses' && addressesAvailable && addressMode === 'form' && (
            <section className="acct-section" aria-labelledby={titleId}>
              <button
                type="button"
                className="acct-back-link"
                onClick={() => {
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

              {addressErrorCount > 0 && (
                <p className="acct-notice" role="alert" data-tone="warning">
                  Please check {addressErrorCount === 1 ? 'the highlighted field' : `the ${addressErrorCount} highlighted fields`} below.
                </p>
              )}

              <form className="acct-form" noValidate aria-busy={busy} onSubmit={handleAddressSubmit}>
                <div className="acct-form-grid">
                  <div className="acct-field">
                    <label htmlFor="addr-recipient">Recipient name</label>
                    <input
                      id="addr-recipient"
                      type="text"
                      autoComplete="name"
                      value={addressDraft.recipientName}
                      aria-invalid={!!addressErrors.recipientName || undefined}
                      aria-describedby={addressErrors.recipientName ? 'addr-recipient-err' : undefined}
                      onChange={event => {
                        setAddressDraft(prev => ({ ...prev, recipientName: event.currentTarget.value }))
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
                    <label htmlFor="addr-mobile">Mobile number</label>
                    <div className="acct-phone-wrap" data-invalid={!!addressErrors.mobile || false}>
                      <span className="acct-phone-prefix">IN +91</span>
                      <input
                        id="addr-mobile"
                        type="tel"
                        inputMode="numeric"
                        autoComplete="tel-national"
                        placeholder="98765 43210"
                        maxLength={16}
                        value={formatNationalMobileDisplay(addressDraft.mobile)}
                        aria-invalid={!!addressErrors.mobile || undefined}
                        aria-describedby={addressErrors.mobile ? 'addr-mobile-err' : undefined}
                        onChange={event => {
                          setAddressDraft(prev => ({ ...prev, mobile: event.currentTarget.value }))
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
                      value={addressDraft.pinCode}
                      aria-invalid={!!addressErrors.pinCode || undefined}
                      aria-describedby={addressErrors.pinCode ? 'addr-pin-err' : undefined}
                      onChange={event => {
                        setAddressDraft(prev => ({ ...prev, pinCode: event.currentTarget.value.replace(/[^\d]/g, '').slice(0, 6) }))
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
                      value={addressDraft.houseNumber}
                      aria-invalid={!!addressErrors.houseNumber || undefined}
                      aria-describedby={addressErrors.houseNumber ? 'addr-house-err' : undefined}
                      onChange={event => {
                        setAddressDraft(prev => ({ ...prev, houseNumber: event.currentTarget.value }))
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
                      value={addressDraft.street}
                      aria-invalid={!!addressErrors.street || undefined}
                      aria-describedby={addressErrors.street ? 'addr-street-err' : undefined}
                      onChange={event => {
                        setAddressDraft(prev => ({ ...prev, street: event.currentTarget.value }))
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
                      value={addressDraft.locality}
                      aria-invalid={!!addressErrors.locality || undefined}
                      aria-describedby={addressErrors.locality ? 'addr-locality-err' : undefined}
                      onChange={event => {
                        setAddressDraft(prev => ({ ...prev, locality: event.currentTarget.value }))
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
                      value={addressDraft.landmark}
                      onChange={event => setAddressDraft(prev => ({ ...prev, landmark: event.currentTarget.value }))}
                    />
                  </div>

                  <div className="acct-field">
                    <label htmlFor="addr-city">City</label>
                    <input
                      id="addr-city"
                      type="text"
                      autoComplete="address-level2"
                      value={addressDraft.city}
                      aria-invalid={!!addressErrors.city || undefined}
                      aria-describedby={addressErrors.city ? 'addr-city-err' : undefined}
                      onChange={event => {
                        setAddressDraft(prev => ({ ...prev, city: event.currentTarget.value }))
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
                      value={addressDraft.state}
                      aria-invalid={!!addressErrors.state || undefined}
                      aria-describedby={addressErrors.state ? 'addr-state-err' : undefined}
                      onChange={event => {
                        setAddressDraft(prev => ({ ...prev, state: event.currentTarget.value }))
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
                  <label className="acct-checkbox">
                    <input
                      type="checkbox"
                      checked={addressDraft.isDefault}
                      onChange={event => setAddressDraft(prev => ({ ...prev, isDefault: event.currentTarget.checked }))}
                    />
                    <span>Use as my default delivery address</span>
                  </label>
                  <span className="acct-country-note">Country: India</span>
                </div>

                <div className="acct-form-actions">
                  <button type="submit" className="acct-pill-primary" disabled={busy}>
                    {busy ? 'Saving…' : editingAddressId ? 'Update address' : 'Save address'}
                  </button>
                  <button
                    type="button"
                    className="acct-pill-ghost"
                    disabled={busy}
                    onClick={() => {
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

              <div className="acct-security-list">
                <div className="acct-security-row">
                  <div>
                    <span className="acct-index-label">Email address</span>
                    <strong className="acct-tabular">
                      {customer.email ?? 'Not added'}
                    </strong>
                    <p>
                      {customer.email
                        ? verificationDescription(customer.emailVerification, 'email')
                        : 'Email addresses are optional for mobile-only accounts.'}
                    </p>
                  </div>
                  <div className="acct-security-meta">
                    {customer.email ? (
                      <VerificationTag state={customer.emailVerification} channel="email" />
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
                        ? verificationDescription(customer.phoneVerification, 'mobile')
                        : 'Add and verify an Indian (+91) mobile number once OTP services launch.'}
                    </p>
                  </div>
                  <div className="acct-security-meta">
                    {customer.maskedPhone ? (
                      <VerificationTag state={customer.phoneVerification} channel="mobile" />
                    ) : (
                      <span className="acct-caption">Linking unavailable</span>
                    )}
                  </div>
                </div>

                <div className="acct-security-row">
                  <div>
                    <span className="acct-index-label">Password</span>
                    <strong>
                      {customer.hasPassword === true
                        ? 'Password sign-in enabled'
                        : customer.hasPassword === false
                          ? 'No password set'
                          : 'Password status unavailable'}
                    </strong>
                    <p>
                      Password changes and recovery are not yet available inside the account portal.
                    </p>
                  </div>
                  <div className="acct-security-meta">
                    <span className="acct-caption">Planned</span>
                  </div>
                </div>
              </div>

              <div className="acct-security-foot">
                <button type="button" className="acct-pill-ghost" disabled={busy} onClick={onSignOut}>
                  {busy ? 'Signing out…' : 'Sign out of this browser'}
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
