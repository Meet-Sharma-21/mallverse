import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import {
  ACCOUNT_SECTIONS,
  accountCustomerFromIdentity,
  customerDisplayName,
  customerInitial,
  customerPrimaryIdentifier,
  emptyAddressDraft,
  formatAddressSummary,
  formatInrMinor,
  formatOrderDate,
  formatShoppingCount,
  INDIAN_STATES,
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
  type SavedAddress,
} from '../src/account/experience/accountModel.ts'
import { createSession } from '../src/account/session.ts'

const frontendRoot = resolve(import.meta.dirname, '..')
const readSrc = (rel: string) => readFileSync(resolve(frontendRoot, rel), 'utf8')

const emailOnlyCustomer: AccountCustomer = {
  id: 'cust-email',
  firstName: null,
  lastName: null,
  email: 'ananya.sharma@mallverse.invalid',
  emailVerification: 'unverified',
  maskedPhone: null,
  phoneVerification: 'unknown',
}

const phoneOnlyCustomer: AccountCustomer = {
  id: 'cust-phone',
  firstName: null,
  lastName: null,
  email: null,
  emailVerification: 'unknown',
  maskedPhone: '+91 ••••• ••345',
  phoneVerification: 'verified',
}

const unknownVerificationCustomer: AccountCustomer = {
  id: 'cust-unknown',
  firstName: null,
  lastName: null,
  email: 'patron@mallverse.invalid',
  emailVerification: 'unknown',
  maskedPhone: '+91 ••••• ••512',
  phoneVerification: 'unknown',
}

test('welcome heading never fabricates a name from email and uses neutral greeting when unavailable', () => {
  assert.equal(welcomeHeading(emailOnlyCustomer), 'Welcome back')
  assert.equal(welcomeHeading(phoneOnlyCustomer), 'Welcome back')
  assert.equal(welcomeHeading({ ...emailOnlyCustomer, firstName: '   ' }), 'Welcome back')
  assert.equal(welcomeHeading({ ...emailOnlyCustomer, firstName: 'Ananya' }), 'Welcome back, Ananya')
  assert.equal(customerDisplayName(emailOnlyCustomer), null)
  assert.equal(customerDisplayName({ ...emailOnlyCustomer, firstName: 'Ananya', lastName: 'Sharma' }), 'Ananya Sharma')
})

test('customer identity presentation supports email-only, phone-only, and nullable email safely', () => {
  assert.equal(customerInitial(emailOnlyCustomer), 'A')
  assert.equal(customerInitial(phoneOnlyCustomer), null)
  assert.equal(customerInitial({ ...phoneOnlyCustomer, firstName: 'rohan' }), 'R')
  assert.equal(customerPrimaryIdentifier(emailOnlyCustomer), 'ananya.sharma@mallverse.invalid')
  assert.equal(customerPrimaryIdentifier(phoneOnlyCustomer), '+91 ••••• ••345')
  assert.equal(
    customerPrimaryIdentifier({ ...phoneOnlyCustomer, email: null, maskedPhone: null }),
    'Customer account',
  )
})

test('unknown verification state never infers verified status from presence of identity', () => {
  assert.equal(verificationLabel(unknownVerificationCustomer.emailVerification, 'email'), 'Verification status unavailable')
  assert.equal(verificationLabel(unknownVerificationCustomer.phoneVerification, 'mobile'), 'Verification status unavailable')
  assert.match(verificationDescription('unknown', 'email'), /cannot confirm/i)
  assert.match(verificationDescription('unknown', 'mobile'), /cannot confirm/i)
  assert.equal(verificationLabel('unverified', 'email'), 'Unverified')
  assert.equal(verificationLabel('verified', 'mobile'), 'Verified')
})

test('account sections include all five concierge destinations', () => {
  assert.deepEqual(ACCOUNT_SECTIONS.map(item => item.id), [
    'overview',
    'profile',
    'orders',
    'addresses',
    'security',
  ])
})

test('order formatting, INR currency, statuses, and progress helpers', () => {
  assert.equal(formatInrMinor(3799800), '₹37,998.00')
  assert.equal(formatInrMinor(12499000), '₹1,24,990.00')
  assert.equal(formatInrMinor(-100), '₹—')
  assert.match(formatOrderDate('2026-12-26T10:15:00Z'), /2026/)

  for (const status of ['placed', 'processing', 'shipped', 'delivered', 'cancelled'] as const) {
    const meta = orderStatusMeta(status)
    assert.ok(meta.label.length > 0)
    assert.ok(meta.symbol.length > 0)
  }
  assert.equal(orderProgressIndex('placed'), 0)
  assert.equal(orderProgressIndex('delivered'), 3)
  assert.equal(orderProgressIndex('cancelled'), -1)

  const sampleOrder: AccountOrder = {
    reference: 'MV-2026-0194',
    placedAtIso: '2026-12-26T10:15:00Z',
    status: 'shipped',
    currency: 'INR',
    subtotalMinor: 3799800,
    shippingMinor: 0,
    totalMinor: 3799800,
    items: [
      { code: 'ELEC-HP-001', name: 'White Wireless Headphones', variantLabel: 'Pearl White', quantity: 1, unitPriceMinor: 2499900 },
      { code: 'ELEC-EB-001', name: 'Wireless Earbuds', variantLabel: 'Champagne Case', quantity: 2, unitPriceMinor: 649950 },
    ],
    delivery: {
      recipientName: 'Ananya Sharma',
      maskedPhone: '+91 ••••• ••345',
      line1: '14B, Marine Crest Residences',
      city: 'Mumbai',
      state: 'Maharashtra',
      pinCode: '400026',
      country: 'India',
    },
  }
  assert.equal(totalOrderUnits(sampleOrder), 3)
})

test('Indian address validation enforces required fields, PIN code, mobile, and state allowlist', () => {
  assert.ok(INDIAN_STATES.includes('Maharashtra'))
  assert.ok(INDIAN_STATES.includes('Delhi'))

  const emptyErrors = validateIndianAddress(emptyAddressDraft(true))
  assert.ok(emptyErrors.recipientName)
  assert.ok(emptyErrors.mobile)
  assert.ok(emptyErrors.pinCode)
  assert.ok(emptyErrors.houseNumber)
  assert.ok(emptyErrors.street)
  assert.ok(emptyErrors.locality)
  assert.ok(emptyErrors.city)
  assert.ok(emptyErrors.state)
  assert.equal(emptyErrors.landmark, undefined)

  const valid = validateIndianAddress({
    recipientName: 'Ananya Sharma',
    mobile: '9876543210',
    pinCode: '400026',
    houseNumber: '14B',
    street: 'Altamount Road',
    locality: 'Cumballa Hill',
    landmark: '',
    city: 'Mumbai',
    state: 'Maharashtra',
    country: 'India',
    isDefault: true,
  })
  assert.deepEqual(valid, {})

  const badPinAndMobile = validateIndianAddress({
    recipientName: 'Ananya Sharma',
    mobile: '1234567890',
    pinCode: '040001',
    houseNumber: '14B',
    street: 'Altamount Road',
    locality: 'Cumballa Hill',
    landmark: '',
    city: 'Mumbai',
    state: 'Unknown State',
    country: 'India',
    isDefault: false,
  })
  assert.ok(badPinAndMobile.mobile)
  assert.ok(badPinAndMobile.pinCode)
  assert.ok(badPinAndMobile.state)

  const summarySource: SavedAddress = {
    id: 'a1',
    recipientName: 'Ananya Sharma',
    mobile: '9876543210',
    maskedMobile: '+91 ••••• ••210',
    pinCode: '400026',
    houseNumber: '14B',
    street: 'Altamount Road',
    locality: 'Cumballa Hill',
    city: 'Mumbai',
    state: 'Maharashtra',
    country: 'India',
    isDefault: true,
  }
  assert.equal(formatAddressSummary(summarySource), 'Cumballa Hill · Mumbai, Maharashtra 400026')
})

test('profile draft validation rejects oversized and control-character inputs', () => {
  assert.deepEqual(validateProfileDraft({ firstName: 'Ananya', lastName: 'Sharma' }), {})
  assert.deepEqual(validateProfileDraft({ firstName: '', lastName: '' }), {})
  assert.ok(validateProfileDraft({ firstName: 'A'.repeat(81), lastName: '' }).firstName)
  assert.ok(validateProfileDraft({ firstName: 'Bad\u0000Name', lastName: '' }).firstName)
})

test('account preview isolation, no mock session or storage writes, and reduced-motion compliance', () => {
  const entrySrc = readSrc('src/account/experience/accountPreviewEntry.tsx')
  const previewSrc = readSrc('src/account/experience/AccountPreviewApp.tsx')
  const experienceSrc = readSrc('src/account/experience/AccountExperience.tsx')
  const dataSrc = readSrc('src/account/experience/accountPreviewData.ts')
  const cssSrc = readSrc('src/account/experience/accountExperience.css')
  const liveAccountSrc = readSrc('src/account/Account.tsx')

  // Preview entry strictly gated to dev account-preview mode.
  assert.match(entrySrc, /import\.meta\.env\.DEV && import\.meta\.env\.MODE === 'account-preview'/)

  // No real session creation, network requests, cookies, or browser storage writes.
  for (const src of [previewSrc, experienceSrc]) {
    assert.doesNotMatch(src, /createSession|fetch\(|localStorage|sessionStorage|document\.cookie|geolocation/i)
  }

  // Synthetic data uses .invalid domains and never invents fake loyalty/membership tiers.
  assert.match(dataSrc, /@mallverse\.invalid/)
  assert.doesNotMatch(experienceSrc, /loyalty|points|tier|platinum|gold member|reward balance/i)

  // Live Account.tsx integrates AccountExperience with live profile/address APIs
  // while keeping orders unavailable and excluding all preview imports/fixtures.
  assert.match(liveAccountSrc, /import \{ AccountExperience, type AccountPendingAction \} from '\.\/experience\/AccountExperience'/)
  assert.match(liveAccountSrc, /createAccountClient\(fetch\)/)
  assert.match(liveAccountSrc, /createCustomerAccountStore\(accountApi/)
  assert.match(liveAccountSrc, /accountCustomerFromProfile\(activeProfile\)/)
  assert.match(liveAccountSrc, /accountCustomerFromIdentity\(customer\)/)
  assert.match(liveAccountSrc, /key=\{accountCustomer\.id\}/)
  assert.match(liveAccountSrc, /isModalDialog=\{false\}/)
  assert.match(liveAccountSrc, /profileEditable\b/)
  assert.match(liveAccountSrc, /ordersAvailable=\{false\}/)
  assert.match(liveAccountSrc, /addressesAvailable\b/)
  assert.match(liveAccountSrc, /addressesEditable\b/)
  assert.match(liveAccountSrc, /useShopping\(\)/)
  assert.match(liveAccountSrc, /mallverse:open-shopping/)
  assert.doesNotMatch(liveAccountSrc, /AccountPreview|accountPreviewData|accountPreviewEntry|authPreview|mallverse\.invalid|MV-2026-|addr-synth-/)
  assert.doesNotMatch(liveAccountSrc, /localStorage|sessionStorage/)

  // Customer UUID is never rendered in AccountExperience markup.
  assert.doesNotMatch(experienceSrc, /\{customer\.id\}/)

  // Live unavailable states stay distinct from empty history or empty addresses.
  assert.match(experienceSrc, /Order history isn’t available yet/)
  assert.match(experienceSrc, /Saved addresses aren’t available yet/)
  assert.match(experienceSrc, /Order history unavailable/)
  assert.match(experienceSrc, /Addresses unavailable/)
  assert.match(experienceSrc, /Name not available yet/)

  // Base auth panel button rules stay scoped away from the integrated concierge view.
  const accountCssSrc = readSrc('src/account/account.css')
  assert.match(accountCssSrc, /\.account-panel\[data-view="account"\]/)
  assert.match(accountCssSrc, /\.account-panel:where\(:not\(\[data-view="account"\]\)\) button/)

  // Shopping drawer listens for account handoff without duplicating state.
  const shoppingBtnSrc = readSrc('src/shopping/ShoppingButton.tsx')
  assert.match(shoppingBtnSrc, /mallverse:open-shopping/)
  assert.match(shoppingBtnSrc, /detail === 'saved' \? 'saved' : 'bag'/)

  // Reduced motion respected explicitly.
  assert.match(cssSrc, /@media \(prefers-reduced-motion: no-preference\)/)
  assert.match(cssSrc, /@media \(prefers-reduced-motion: reduce\)/)
})

test('accountCustomerFromIdentity keeps names, passwords, and verification states unknown', () => {
  const emailOnly = accountCustomerFromIdentity({ id: 'uuid-1', email: 'customer@example.invalid' })
  assert.deepEqual(emailOnly, {
    id: 'uuid-1',
    firstName: null,
    lastName: null,
    email: 'customer@example.invalid',
    emailVerification: 'unknown',
    maskedPhone: null,
    phoneVerification: 'unknown',
    hasPassword: undefined,
  })
  assert.equal(welcomeHeading(emailOnly), 'Welcome back')

  const mobileOnly = accountCustomerFromIdentity({ id: 'uuid-2', email: null, maskedPhone: '+91 ••••• ••345' })
  assert.deepEqual(mobileOnly, {
    id: 'uuid-2',
    firstName: null,
    lastName: null,
    email: null,
    emailVerification: 'unknown',
    maskedPhone: '+91 ••••• ••345',
    phoneVerification: 'unknown',
    hasPassword: undefined,
  })
  assert.equal(customerInitial(mobileOnly), null)
  assert.equal(customerPrimaryIdentifier(mobileOnly), '+91 ••••• ••345')

  const linked = accountCustomerFromIdentity({
    id: 'uuid-3',
    email: 'linked@example.invalid',
    maskedPhone: '+91 ••••• ••999',
  })
  assert.equal(linked.emailVerification, 'unknown')
  assert.equal(linked.phoneVerification, 'unknown')
  assert.equal(linked.hasPassword, undefined)
})

test('formatShoppingCount handles regular numbers and large BigInt quantities cleanly', () => {
  assert.equal(formatShoppingCount(0), '0')
  assert.equal(formatShoppingCount(4), '4')
  assert.equal(formatShoppingCount(99), '99')
  assert.equal(formatShoppingCount(100), '99+')
  assert.equal(formatShoppingCount(12n), '12')
  assert.equal(formatShoppingCount(150n), '99+')
})

test('cross-tab revalidation replaces stale customer identity completely on account switch', async () => {
  let active = Response.json({ id: 'cust-a', email: 'first@example.invalid' })
  const session = createSession(async () => active.clone())
  await session.restore()
  assert.deepEqual(session.snapshot().customer, { id: 'cust-a', email: 'first@example.invalid' })

  active = Response.json({ id: 'cust-b', email: null, masked_phone: '+91 ••••• ••789' })
  await session.revalidate()
  assert.deepEqual(session.snapshot().customer, { id: 'cust-b', email: null, maskedPhone: '+91 ••••• ••789' })
  assert.equal(accountCustomerFromIdentity(session.snapshot().customer!).email, null)
})
