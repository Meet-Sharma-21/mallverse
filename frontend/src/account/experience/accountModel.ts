import { validateMobileIdentity } from '../otp.ts'
import type { Identity } from '../session.ts'

export type AccountSection = 'overview' | 'profile' | 'orders' | 'addresses' | 'security'
export type VerificationState = 'verified' | 'unverified' | 'unknown'
export type OrderStatus = 'placed' | 'processing' | 'shipped' | 'delivered' | 'cancelled'

export type AccountCustomer = Readonly<{
  id: string
  firstName?: string | null
  lastName?: string | null
  email: string | null
  emailVerification: VerificationState
  maskedPhone: string | null
  phoneVerification: VerificationState
  hasPassword?: boolean
}>

export type OrderItem = Readonly<{
  code: string
  name: string
  variantLabel: string
  quantity: number
  unitPriceMinor: number
  thumbnailUrl?: string
}>

export type OrderAddressSummary = Readonly<{
  recipientName: string
  maskedPhone: string
  line1: string
  city: string
  state: string
  pinCode: string
  country: string
}>

export type AccountOrder = Readonly<{
  reference: string
  placedAtIso: string
  status: OrderStatus
  currency: 'INR'
  subtotalMinor: number
  shippingMinor: number
  totalMinor: number
  items: readonly OrderItem[]
  delivery: OrderAddressSummary
}>

export const MAX_SAVED_ADDRESSES = 20

export type SavedAddress = Readonly<{
  id: string
  recipientName: string
  mobile: string
  maskedMobile: string
  pinCode: string
  houseNumber: string
  street: string
  locality: string
  landmark?: string
  city: string
  state: string
  country: 'India'
  isDefault: boolean
  createdAt?: string
  updatedAt?: string
}>

export type AddressDraft = Readonly<{
  recipientName: string
  mobile: string
  pinCode: string
  houseNumber: string
  street: string
  locality: string
  landmark: string
  city: string
  state: string
  country: 'India'
  isDefault: boolean
}>

export type AddressField =
  | 'recipientName'
  | 'mobile'
  | 'pinCode'
  | 'houseNumber'
  | 'street'
  | 'locality'
  | 'landmark'
  | 'city'
  | 'state'

export type AddressErrors = Partial<Record<AddressField, string>>

export type ProfileDraft = Readonly<{
  firstName: string
  lastName: string
}>

export type ProfileErrors = Partial<Record<'firstName' | 'lastName', string>>

export type ShoppingSyncMode = 'local' | 'synced' | 'syncing' | 'unavailable'

export type GuestShoppingSummary = Readonly<{
  bagCount: number | bigint | null
  wishlistCount: number | null
  syncMode?: ShoppingSyncMode
}>

// Map an authenticated cookie-session identity without fabricating names,
// emails, passwords, or verification states the backend has not confirmed.
export function accountCustomerFromIdentity(identity: Identity): AccountCustomer {
  return {
    id: identity.id,
    firstName: null,
    lastName: null,
    email: identity.email,
    emailVerification: 'unknown',
    maskedPhone: identity.maskedPhone ?? null,
    phoneVerification: 'unknown',
    hasPassword: undefined,
  }
}

export function formatShoppingCount(count: number | bigint): string {
  return typeof count === 'bigint'
    ? (count > 99n ? '99+' : String(count))
    : (count > 99 ? '99+' : String(count))
}

export const ACCOUNT_SECTIONS: readonly Readonly<{ id: AccountSection; label: string; shortLabel: string }>[] = [
  { id: 'overview', label: 'Overview', shortLabel: 'Overview' },
  { id: 'profile', label: 'Personal details', shortLabel: 'Details' },
  { id: 'orders', label: 'My orders', shortLabel: 'Orders' },
  { id: 'addresses', label: 'Saved addresses', shortLabel: 'Addresses' },
  { id: 'security', label: 'Account & security', shortLabel: 'Security' },
] as const

export const INDIAN_STATES: readonly string[] = [
  'Andhra Pradesh',
  'Arunachal Pradesh',
  'Assam',
  'Bihar',
  'Chhattisgarh',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Jharkhand',
  'Karnataka',
  'Kerala',
  'Madhya Pradesh',
  'Maharashtra',
  'Manipur',
  'Meghalaya',
  'Mizoram',
  'Nagaland',
  'Odisha',
  'Punjab',
  'Rajasthan',
  'Sikkim',
  'Tamil Nadu',
  'Telangana',
  'Tripura',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
  'Andaman and Nicobar Islands',
  'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi',
  'Jammu and Kashmir',
  'Ladakh',
  'Lakshadweep',
  'Puducherry',
] as const

// Preserve Indic joiners (ZWJ/ZWNJ) while rejecting control, surrogate,
// line-break, and other format characters to match backend AccountInput rules.
const invalidAccountChars = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]|(?![\u200C\u200D])\p{Cf}/u

export function hasInvalidAccountChars(value: string): boolean {
  return invalidAccountChars.test(value)
}

export function normalizeAccountText(value: string): string {
  return value.normalize('NFC').replace(/^\p{Zs}+|\p{Zs}+$/gu, '')
}

export function unicodeLength(value: string): number {
  return Array.from(value).length
}

export function cleanOptionalName(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = normalizeAccountText(value)
  return trimmed.length > 0 ? trimmed : null
}

// Never derive or fabricate a customer name from their email address.
export function welcomeHeading(customer: AccountCustomer): string {
  const first = cleanOptionalName(customer.firstName)
  return first ? `Welcome back, ${first}` : 'Welcome back'
}

export function customerDisplayName(customer: AccountCustomer): string | null {
  const first = cleanOptionalName(customer.firstName)
  const last = cleanOptionalName(customer.lastName)
  if (first && last) return `${first} ${last}`
  return first ?? last ?? null
}

// Returns a single uppercase monogram letter only from an explicit name or email.
// Phone-only accounts without a name return null so the UI renders a neutral icon.
export function customerInitial(customer: AccountCustomer): string | null {
  const first = cleanOptionalName(customer.firstName)
  if (first) return Array.from(first)[0].toUpperCase()
  if (customer.email) {
    const trimmed = customer.email.trim()
    if (trimmed) return Array.from(trimmed)[0].toUpperCase()
  }
  return null
}

export function customerPrimaryIdentifier(customer: AccountCustomer): string {
  if (customer.email) return customer.email
  if (customer.maskedPhone) return customer.maskedPhone
  return 'Customer account'
}

export function verificationLabel(state: VerificationState, channel: 'email' | 'mobile'): string {
  if (state === 'verified') return channel === 'email' ? 'Verified' : 'Verified'
  if (state === 'unverified') return 'Unverified'
  return 'Verification status unavailable'
}

export function verificationDescription(state: VerificationState, channel: 'email' | 'mobile'): string {
  if (state === 'verified') {
    return channel === 'email'
      ? 'This email address is verified.'
      : 'This mobile number is verified.'
  }
  if (state === 'unverified') {
    return channel === 'email'
      ? 'Email verification is not yet complete.'
      : 'Mobile verification is not yet complete.'
  }
  return channel === 'email'
    ? 'We cannot confirm verification status yet.'
    : 'We cannot confirm verification status yet.'
}

const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

export function formatInrMinor(amountMinor: number): string {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) return '₹—'
  return inrFormatter.format(amountMinor / 100)
}

export function formatOrderDate(isoDate: string): string {
  const parsed = Date.parse(isoDate)
  if (!Number.isFinite(parsed)) return isoDate
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(parsed))
}

export function orderStatusMeta(status: OrderStatus): Readonly<{ label: string; symbol: string; tone: 'neutral' | 'gold' | 'success' | 'muted' }> {
  switch (status) {
    case 'placed':
      return { label: 'Order placed', symbol: '○', tone: 'neutral' }
    case 'processing':
      return { label: 'Processing', symbol: '◐', tone: 'gold' }
    case 'shipped':
      return { label: 'Shipped', symbol: '◔', tone: 'gold' }
    case 'delivered':
      return { label: 'Delivered', symbol: '●', tone: 'success' }
    case 'cancelled':
      return { label: 'Cancelled', symbol: '×', tone: 'muted' }
  }
}

export const ORDER_PROGRESS_STEPS: readonly OrderStatus[] = ['placed', 'processing', 'shipped', 'delivered'] as const

export function orderProgressIndex(status: OrderStatus): number {
  return ORDER_PROGRESS_STEPS.indexOf(status)
}

export function totalOrderUnits(order: AccountOrder): number {
  return order.items.reduce((sum, item) => sum + item.quantity, 0)
}

export function emptyAddressDraft(isFirst = false): AddressDraft {
  return {
    recipientName: '',
    mobile: '',
    pinCode: '',
    houseNumber: '',
    street: '',
    locality: '',
    landmark: '',
    city: '',
    state: '',
    country: 'India',
    isDefault: isFirst,
  }
}

export function normalizeAddressMobileToNational(raw: string): string {
  const checked = validateMobileIdentity(raw)
  return checked.ok ? checked.nationalDigits : raw.trim()
}

export function draftFromAddress(address: SavedAddress): AddressDraft {
  return {
    recipientName: address.recipientName,
    mobile: normalizeAddressMobileToNational(address.mobile),
    pinCode: address.pinCode,
    houseNumber: address.houseNumber,
    street: address.street,
    locality: address.locality,
    landmark: address.landmark ?? '',
    city: address.city,
    state: address.state,
    country: 'India',
    isDefault: address.isDefault,
  }
}

export function validateProfileDraft(draft: ProfileDraft): ProfileErrors {
  const errors: ProfileErrors = {}
  if (hasInvalidAccountChars(draft.firstName)) {
    errors.firstName = 'Enter a valid first name without line breaks or control characters.'
  } else if (unicodeLength(normalizeAccountText(draft.firstName)) > 80) {
    errors.firstName = 'Enter a valid first name (up to 80 characters).'
  }
  if (hasInvalidAccountChars(draft.lastName)) {
    errors.lastName = 'Enter a valid last name without line breaks or control characters.'
  } else if (unicodeLength(normalizeAccountText(draft.lastName)) > 80) {
    errors.lastName = 'Enter a valid last name (up to 80 characters).'
  }
  return errors
}

function validateTextField(raw: string, limit: number, messages: { required: string; invalid: string }): string | undefined {
  if (hasInvalidAccountChars(raw)) return messages.invalid
  const clean = normalizeAccountText(raw)
  if (!clean) return messages.required
  if (unicodeLength(clean) > limit) return messages.invalid
  return undefined
}

export function validateIndianAddress(draft: AddressDraft): AddressErrors {
  const errors: AddressErrors = {}

  const recipientErr = validateTextField(draft.recipientName, 100, {
    required: 'Enter the recipient’s name.',
    invalid: 'Enter a valid recipient name (up to 100 characters).',
  })
  if (recipientErr) errors.recipientName = recipientErr

  const phoneCheck = validateMobileIdentity(draft.mobile)
  if (!phoneCheck.ok) errors.mobile = phoneCheck.message

  const pin = normalizeAccountText(draft.pinCode)
  if (!pin) errors.pinCode = 'Enter a 6-digit PIN code.'
  else if (!/^[1-9]\d{5}$/.test(pin)) errors.pinCode = 'Enter a valid 6-digit Indian PIN code.'

  const houseErr = validateTextField(draft.houseNumber, 120, {
    required: 'Enter the house, flat, or apartment number.',
    invalid: 'Enter a valid house or flat number (up to 120 characters).',
  })
  if (houseErr) errors.houseNumber = houseErr

  const streetErr = validateTextField(draft.street, 160, {
    required: 'Enter the building or street name.',
    invalid: 'Enter a valid building or street name (up to 160 characters).',
  })
  if (streetErr) errors.street = streetErr

  const localityErr = validateTextField(draft.locality, 120, {
    required: 'Enter the locality or area.',
    invalid: 'Enter a valid locality or area (up to 120 characters).',
  })
  if (localityErr) errors.locality = localityErr

  if (hasInvalidAccountChars(draft.landmark) || unicodeLength(normalizeAccountText(draft.landmark)) > 120) {
    errors.landmark = 'Enter a shorter landmark (up to 120 characters).'
  }

  const cityErr = validateTextField(draft.city, 100, {
    required: 'Enter the city or town.',
    invalid: 'Enter a valid city or town (up to 100 characters).',
  })
  if (cityErr) errors.city = cityErr

  const state = normalizeAccountText(draft.state)
  if (!state || !INDIAN_STATES.includes(state)) errors.state = 'Select a state or union territory.'

  return errors
}

export function formatAddressSummary(address: SavedAddress): string {
  return [address.locality, `${address.city}, ${address.state} ${address.pinCode}`].filter(Boolean).join(' · ')
}
