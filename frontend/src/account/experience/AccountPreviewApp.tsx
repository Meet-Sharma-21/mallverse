import { useEffect, useState } from 'react'
import atrium from '../../home/arrival-atrium.webp'
import { maskPhone } from '../otp.ts'
import { AccountExperience } from './AccountExperience.tsx'
import {
  ACCOUNT_SECTIONS,
  type AccountCustomer,
  type AccountSection,
  type AddressDraft,
  type ProfileDraft,
  type SavedAddress,
} from './accountModel.ts'
import {
  PREVIEW_PERSONAS,
  resolveInitialPersona,
  resolveInitialSection,
  type PreviewPersonaId,
} from './accountPreviewData.ts'
import './accountExperience.css'
import './accountPreview.css'

function getPersona(id: PreviewPersonaId) {
  return PREVIEW_PERSONAS.find(item => item.id === id) ?? PREVIEW_PERSONAS[0]
}

export function AccountPreviewApp() {
  const search = window.location.search
  const initialPersona = getPersona(resolveInitialPersona(search))
  const params = new URLSearchParams(search)
  const initialOrderRef = params.get('order')
  const hideChrome = params.get('chrome') === '0'
  const autoOpenAddrForm = params.get('addrForm') === '1'

  const [personaId, setPersonaId] = useState<PreviewPersonaId>(initialPersona.id)
  const [customer, setCustomer] = useState<AccountCustomer>(initialPersona.customer)
  const [orders, setOrders] = useState(initialPersona.orders)
  const [addresses, setAddresses] = useState<readonly SavedAddress[]>(initialPersona.addresses)
  const [shoppingSummary, setShoppingSummary] = useState(initialPersona.shoppingSummary)
  const [section, setSection] = useState<AccountSection>(resolveInitialSection(search))
  const [selectedOrderRef, setSelectedOrderRef] = useState<string | null>(initialOrderRef)
  const [statusMessage, setStatusMessage] = useState<string | undefined>(undefined)
  const [statusTone, setStatusTone] = useState<'info' | 'warning' | 'success'>('info')
  const [busy, setBusy] = useState(false)

  // Allow URL param ?addrForm=1 to open Add Address directly for screenshot verification.
  useEffect(() => {
    if (!autoOpenAddrForm) return
    const timer = window.setTimeout(() => {
      document.querySelector<HTMLButtonElement>('.acct-head-cta')?.click()
    }, 80)
    return () => window.clearTimeout(timer)
  }, [autoOpenAddrForm])

  function switchPersona(nextId: PreviewPersonaId) {
    const next = getPersona(nextId)
    setPersonaId(next.id)
    setCustomer(next.customer)
    setOrders(next.orders)
    setAddresses(next.addresses)
    setShoppingSummary(next.shoppingSummary)
    setSelectedOrderRef(null)
    setStatusMessage(undefined)
  }

  function handleSaveProfile(draft: ProfileDraft) {
    setBusy(true)
    setStatusMessage(undefined)
    window.setTimeout(() => {
      setCustomer(prev => ({
        ...prev,
        firstName: draft.firstName || null,
        lastName: draft.lastName || null,
      }))
      setBusy(false)
      setStatusTone('success')
      setStatusMessage('Saved in preview only — not persisted to any backend.')
    }, 220)
  }

  function handleSaveAddress(draft: AddressDraft, editingId: string | null) {
    const maskedMobile = maskPhone(`+91${draft.mobile.replace(/[^\d]/g, '').slice(-10)}`)
    setBusy(true)
    setStatusMessage(undefined)
    window.setTimeout(() => {
      setAddresses(prev => {
        const cleared = draft.isDefault ? prev.map(item => ({ ...item, isDefault: false })) : [...prev]
        if (editingId) {
          return cleared.map(item => item.id === editingId
            ? {
                ...item,
                recipientName: draft.recipientName,
                mobile: draft.mobile,
                maskedMobile,
                pinCode: draft.pinCode,
                houseNumber: draft.houseNumber,
                street: draft.street,
                locality: draft.locality,
                landmark: draft.landmark || undefined,
                city: draft.city,
                state: draft.state,
                isDefault: draft.isDefault || cleared.length === 1,
              }
            : item)
        }
        const created: SavedAddress = {
          id: `addr-preview-${Date.now()}`,
          recipientName: draft.recipientName,
          mobile: draft.mobile,
          maskedMobile,
          pinCode: draft.pinCode,
          houseNumber: draft.houseNumber,
          street: draft.street,
          locality: draft.locality,
          landmark: draft.landmark || undefined,
          city: draft.city,
          state: draft.state,
          country: 'India',
          isDefault: draft.isDefault || cleared.length === 0,
        }
        return [created, ...cleared]
      })
      setBusy(false)
      setStatusTone('success')
      setStatusMessage(editingId
        ? 'Address updated in preview only — not saved to any server.'
        : 'Address added in preview only — not saved to any server.')
    }, 200)
  }

  function handleSetDefault(id: string) {
    setAddresses(prev => prev.map(item => ({ ...item, isDefault: item.id === id })))
    setStatusTone('info')
    setStatusMessage('Default address changed in preview only.')
  }

  function handleDeleteAddress(id: string) {
    setAddresses(prev => {
      const remaining = prev.filter(item => item.id !== id)
      if (remaining.length > 0 && !remaining.some(item => item.isDefault)) {
        return remaining.map((item, idx) => (idx === 0 ? { ...item, isDefault: true } : item))
      }
      return remaining
    })
    setStatusTone('info')
    setStatusMessage('Address removed from preview only.')
  }

  return (
    <div className="acct-preview-shell">
      <div className="acct-preview-backdrop" aria-hidden="true">
        <img src={atrium} alt="" />
        <div className="acct-preview-scrim" />
      </div>

      <main className="acct-preview-stage" aria-label="Luxury customer account preview">
        <AccountExperience
          customer={customer}
          section={section}
          selectedOrderRef={selectedOrderRef}
          orders={orders}
          addresses={addresses}
          shoppingSummary={shoppingSummary}
          previewMode
          profileEditable
          addressesEditable
          busy={busy}
          statusMessage={statusMessage}
          statusTone={statusTone}
          onSectionChange={next => {
            setStatusMessage(undefined)
            setSection(next)
          }}
          onSelectOrder={setSelectedOrderRef}
          onSaveProfile={handleSaveProfile}
          onSaveAddress={handleSaveAddress}
          onSetDefaultAddress={handleSetDefault}
          onDeleteAddress={handleDeleteAddress}
          onOpenBag={() => {
            setStatusTone('info')
            setStatusMessage('Preview note: opens the existing guest Shopping Bag drawer in the live app.')
          }}
          onOpenWishlist={() => {
            setStatusTone('info')
            setStatusMessage('Preview note: opens the existing guest Wishlist drawer in the live app.')
          }}
          onBrowseCatalogue={() => {
            setStatusTone('info')
            setStatusMessage('Preview note: navigates to the Digital Boutique catalogue in the live app.')
          }}
          onSignOut={() => {
            setStatusTone('info')
            setStatusMessage('Preview only — no real customer session exists to sign out.')
          }}
          onClose={() => {
            setStatusTone('info')
            setStatusMessage('Preview note: closes the account panel and returns focus to MallVerse.')
          }}
        />
      </main>

      {!hideChrome && (
        <aside className="acct-preview-bar" aria-label="Preview controls">
          <div className="acct-preview-badge">Account Preview · Synthetic Data · Not Connected to Live Backend</div>
          <div className="acct-preview-row">
            {ACCOUNT_SECTIONS.map(item => (
              <button
                key={item.id}
                type="button"
                aria-pressed={section === item.id}
                onClick={() => {
                  setStatusMessage(undefined)
                  setSelectedOrderRef(null)
                  setSection(item.id)
                }}
              >
                {item.label}
              </button>
            ))}
            <span className="acct-preview-sep" aria-hidden="true">|</span>
            {PREVIEW_PERSONAS.map(persona => (
              <button
                key={persona.id}
                type="button"
                data-kind="persona"
                aria-pressed={personaId === persona.id}
                onClick={() => switchPersona(persona.id)}
              >
                {persona.label}
              </button>
            ))}
          </div>
        </aside>
      )}
    </div>
  )
}
