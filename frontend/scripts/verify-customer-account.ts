import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import {
  accountCustomerFromProfile,
  buildAddressCreatePayload,
  buildAddressPatchPayload,
  buildProfilePatch,
  createAccountClient,
  MAX_SAVED_ADDRESSES,
  parseAddressList,
  parseCustomerProfile,
  parseSavedAddress,
} from '../src/account/accountApi.ts'
import { createCustomerAccountStore } from '../src/account/customerAccountStore.ts'
import {
  customerDisplayName,
  customerInitial,
  draftFromAddress,
  validateIndianAddress,
  validateProfileDraft,
  welcomeHeading,
  type AddressDraft,
} from '../src/account/experience/accountModel.ts'

const frontendRoot = resolve(import.meta.dirname, '..')
const readSrc = (rel: string) => readFileSync(resolve(frontendRoot, rel), 'utf8')

const CUST_A = '51f5fae7-63c1-4fc0-a8c9-151418c3f2e1'
const CUST_B = '7b2a1d90-4c6e-49a1-9b34-2e15a6c7d8e9'
const ADDR_1 = '11111111-2222-4333-8444-555555555501'
const ADDR_2 = '11111111-2222-4333-8444-555555555502'

const rawProfileA = {
  id: CUST_A,
  first_name: null,
  last_name: null,
  email: 'patron@mallverse.invalid',
  masked_phone: null,
  email_verified: false,
  phone_verified: false,
  has_password: true,
}

const rawProfilePhoneOnly = {
  id: CUST_B,
  first_name: 'अनन्या',
  last_name: 'सेन',
  email: null,
  masked_phone: '+91 ••••• ••012',
  email_verified: false,
  phone_verified: true,
  has_password: false,
}

function makeRawAddress(overrides: Record<string, unknown> = {}) {
  return {
    id: ADDR_1,
    recipient_name: 'अनन्या सेन',
    mobile: '+919000000011',
    masked_mobile: '+91 ••••• ••011',
    house_number: '4B',
    street: 'Fixture Street',
    locality: 'Fixture Area',
    landmark: null,
    city: 'Mumbai',
    state: 'Maharashtra',
    pin_code: '400001',
    country_code: 'IN',
    is_default: true,
    created_at: '2027-01-01T07:00:00+00:00',
    updated_at: '2027-01-01T07:00:00+00:00',
    ...overrides,
  }
}

const validDraft: AddressDraft = {
  recipientName: 'Ananya Sen',
  mobile: '+91 90000 00011',
  pinCode: '400001',
  houseNumber: '4B',
  street: 'Fixture Street',
  locality: 'Fixture Area',
  landmark: '',
  city: 'Mumbai',
  state: 'Maharashtra',
  country: 'India',
  isDefault: true,
}

test('profile parser validates strict contract and maps verification and password flags honestly', () => {
  const emailUnverified = parseCustomerProfile(rawProfileA)
  assert.ok(emailUnverified)
  assert.equal(emailUnverified.firstName, null)
  assert.equal(emailUnverified.emailVerified, false)
  assert.equal(emailUnverified.hasPassword, true)

  const mappedEmail = accountCustomerFromProfile(emailUnverified)
  assert.equal(mappedEmail.emailVerification, 'unverified')
  assert.equal(mappedEmail.phoneVerification, 'unknown')
  assert.equal(mappedEmail.hasPassword, true)
  assert.equal(welcomeHeading(mappedEmail), 'Welcome back')
  assert.equal(customerInitial(mappedEmail), 'P')

  const phoneOnly = parseCustomerProfile(rawProfilePhoneOnly)
  assert.ok(phoneOnly)
  const mappedPhone = accountCustomerFromProfile(phoneOnly)
  assert.equal(mappedPhone.email, null)
  assert.equal(mappedPhone.emailVerification, 'unknown')
  assert.equal(mappedPhone.phoneVerification, 'verified')
  assert.equal(mappedPhone.hasPassword, false)
  assert.equal(welcomeHeading(mappedPhone), 'Welcome back, अनन्या')
  assert.equal(customerDisplayName(mappedPhone), 'अनन्या सेन')
  assert.equal(customerInitial(mappedPhone), 'अ')

  // Reject missing fields, invalid types, unmasked phones, or missing both identities.
  for (const invalid of [
    { ...rawProfileA, email_verified: 'true' },
    { ...rawProfileA, has_password: undefined },
    { ...rawProfileA, email: null, masked_phone: null },
    { ...rawProfileA, email: null, masked_phone: '+919000000012' },
    { ...rawProfileA, id: 'not-a-uuid' },
    { ...rawProfileA, first_name: 42 },
  ]) {
    assert.equal(parseCustomerProfile(invalid), null)
  }
})

test('address parser, E.164 draft normalization, and patch builder match backend contract', () => {
  const parsed = parseSavedAddress(makeRawAddress({ landmark: 'Marine Gate', owner_id: 'discard', slot: 1 }))
  assert.ok(parsed)
  assert.equal(parsed.country, 'India')
  assert.equal(parsed.mobile, '+919000000011')
  assert.equal(parsed.maskedMobile, '+91 ••••• ••011')
  assert.equal(parsed.landmark, 'Marine Gate')
  assert.equal('owner_id' in parsed, false)
  assert.equal('slot' in parsed, false)

  // Editing draft strips +91 so formatNationalMobileDisplay renders 10 digits cleanly.
  const draft = draftFromAddress(parsed)
  assert.equal(draft.mobile, '9000000011')
  assert.equal(buildAddressPatchPayload(parsed, draft), null)

  const edited = buildAddressPatchPayload(parsed, { ...draft, landmark: '', pinCode: '400026', isDefault: false })
  assert.deepEqual(edited, { landmark: null, pin_code: '400026' })
  assert.equal('is_default' in (edited ?? {}), false)

  const createPayload = buildAddressCreatePayload(validDraft, true)
  assert.deepEqual(createPayload, {
    recipient_name: 'Ananya Sen',
    mobile: '+919000000011',
    house_number: '4B',
    street: 'Fixture Street',
    locality: 'Fixture Area',
    landmark: null,
    city: 'Mumbai',
    state: 'Maharashtra',
    pin_code: '400001',
    country_code: 'IN',
    is_default: true,
  })

  // Reject malformed addresses.
  for (const invalid of [
    makeRawAddress({ mobile: '9000000011' }),
    makeRawAddress({ pin_code: '040001' }),
    makeRawAddress({ state: 'Invalid State' }),
    makeRawAddress({ country_code: 'US' }),
    makeRawAddress({ id: 'bad-id' }),
    makeRawAddress({ created_at: 'not-a-date' }),
  ]) {
    assert.equal(parseSavedAddress(invalid), null)
  }
  assert.equal(parseAddressList({ addresses: [makeRawAddress()] })?.length, 1)
  assert.equal(parseAddressList({ addresses: 'bad' }), null)
})

test('Unicode NFC names, Indic joiners, nullable clears, and control character rejection', () => {
  const decomposed = 'e\u0301'.repeat(80)
  assert.deepEqual(validateProfileDraft({ firstName: decomposed, lastName: 'राम\u200Dकृष्ण' }), {})
  assert.ok(validateProfileDraft({ firstName: 'अ'.repeat(81), lastName: '' }).firstName)
  assert.ok(validateProfileDraft({ firstName: 'Line\nBreak', lastName: '' }).firstName)
  assert.ok(validateProfileDraft({ firstName: 'Zero\u200BWidth', lastName: '' }).firstName)

  assert.deepEqual(buildProfilePatch({ firstName: 'Ananya', lastName: 'Sen' }, { firstName: 'Ananya', lastName: 'Sen' }), null)
  assert.deepEqual(buildProfilePatch({ firstName: 'Ananya', lastName: 'Sen' }, { firstName: '  ', lastName: 'Sen' }), { first_name: null })
  assert.deepEqual(buildProfilePatch({ firstName: null, lastName: null }, { firstName: 'e\u0301', lastName: 'सेन' }), {
    first_name: '\u00e9',
    last_name: 'सेन',
  })

  assert.ok(validateIndianAddress({ ...validDraft, recipientName: 'Bad\nName' }).recipientName)
  assert.ok(validateIndianAddress({ ...validDraft, landmark: 'A'.repeat(121) }).landmark)
  assert.ok(validateIndianAddress({ ...validDraft, landmark: 'Bad\tLandmark' }).landmark)
})

test('account API client sends exact methods, headers, cookies, CSRF, no-store, and empty bodies', async () => {
  const calls: { url: string; init: RequestInit }[] = []
  const replies = [
    Response.json(rawProfileA),
    Response.json(rawProfilePhoneOnly),
    Response.json({ addresses: [] }),
    Response.json(makeRawAddress(), { status: 201 }),
    Response.json(makeRawAddress({ city: 'Pune' })),
    Response.json(makeRawAddress({ is_default: true })),
    new Response(null, { status: 204 }),
  ]
  const client = createAccountClient(async (url, init) => {
    calls.push({ url: String(url), init: init! })
    return replies.shift()!
  })

  await client.getProfile()
  await client.updateProfile({ first_name: 'अनन्या' })
  await client.listAddresses()
  await client.createAddress(buildAddressCreatePayload(validDraft, true))
  await client.updateAddress(ADDR_1, { city: 'Pune' })
  await client.setDefaultAddress(ADDR_1)
  await client.deleteAddress(ADDR_1)

  assert.deepEqual(calls.map(c => `${c.init.method} ${c.url}`), [
    'GET /api/v1/account/profile',
    'PATCH /api/v1/account/profile',
    'GET /api/v1/account/addresses',
    'POST /api/v1/account/addresses',
    `PATCH /api/v1/account/addresses/${ADDR_1}`,
    `PATCH /api/v1/account/addresses/${ADDR_1}/default`,
    `DELETE /api/v1/account/addresses/${ADDR_1}`,
  ])

  for (const call of calls) {
    const headers = new Headers(call.init.headers)
    assert.equal(call.init.credentials, 'include')
    assert.equal(call.init.cache, 'no-store')
    assert.equal(call.init.redirect, 'error')
    assert.equal(headers.has('Authorization') || headers.has('Cookie'), false)
    const isRead = call.init.method === 'GET'
    const isEmptyMutation = call.init.method === 'DELETE' || call.url.endsWith('/default')
    assert.equal(headers.get('X-MallVerse-CSRF'), isRead ? null : '1')
    if (isRead || isEmptyMutation) {
      assert.equal(call.init.body, undefined)
      assert.equal(headers.get('Content-Type'), null)
    } else {
      assert.equal(headers.get('Content-Type'), 'application/json')
      assert.equal(typeof call.init.body, 'string')
    }
  }
})

test('account API client rejects non-UUID address IDs and sanitizes 401/403/404/409/422/429/503/network', async () => {
  let called = false
  const guardClient = createAccountClient(async () => {
    called = true
    return new Response(null, { status: 204 })
  })
  assert.equal((await guardClient.deleteAddress('../malls')).code, 'not_found')
  assert.equal(called, false)

  const makeStatus = (status: number, headers?: Record<string, string>) =>
    createAccountClient(async () => new Response(JSON.stringify({ detail: 'secret-sql-state' }), { status, headers }))

  for (const [status, expectedCode] of [
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [409, 'address_limit'],
    [422, 'validation'],
    [429, 'rate_limited'],
    [503, 'unavailable'],
  ] as const) {
    const result = await makeStatus(status, status === 429 ? { 'Retry-After': '15' } : undefined).createAddress(
      buildAddressCreatePayload(validDraft, false),
    )
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.equal(result.code, expectedCode)
      assert.doesNotMatch(result.message, /secret-sql-state/)
      if (status === 429) assert.match(result.message, /0:15/)
      if (status === 409) assert.match(result.message, /20/)
    }
  }

  const netFail = await createAccountClient(async () => { throw new Error('ECONNREFUSED private') }).getProfile()
  assert.equal(netFail.ok, false)
  if (!netFail.ok) {
    assert.equal(netFail.code, 'network')
    assert.doesNotMatch(netFail.message, /ECONNREFUSED|private/)
  }
})

test('store handles profile editing, validation/network preservation, and concurrent mutation locks', async () => {
  let releaseSave!: () => void
  let patchCount = 0
  let shouldFail = true

  const store = createCustomerAccountStore(createAccountClient(async (url, init) => {
    if (String(url).endsWith('/profile') && init?.method === 'GET') return Response.json(rawProfileA)
    if (String(url).endsWith('/profile') && init?.method === 'PATCH') {
      patchCount++
      await new Promise<void>(resolve => { releaseSave = resolve })
      if (shouldFail) return new Response(null, { status: 503 })
      return Response.json({ ...rawProfileA, first_name: 'अनन्या', last_name: 'सेन' })
    }
    return Response.json({ addresses: [] })
  }))

  store.bindCustomer(CUST_A)
  await store.loadProfile()
  assert.equal(store.snapshot().profile?.firstName, null)

  // Concurrent double submit sends only one PATCH request.
  const first = store.saveProfile({ firstName: 'अनन्या', lastName: 'सेन' })
  const duplicate = store.saveProfile({ firstName: 'अन्य', lastName: 'नाम' })
  assert.equal(patchCount, 1)
  releaseSave()
  const [firstRes, dupRes] = await Promise.all([first, duplicate])
  assert.equal(firstRes.ok, false)
  assert.equal(dupRes.ok, false)
  assert.equal(store.snapshot().profile?.firstName, null)
  assert.equal(store.snapshot().feedback?.tone, 'warning')

  // Retry succeeds and updates authoritative profile.
  shouldFail = false
  const retry = store.saveProfile({ firstName: 'अनन्या', lastName: 'सेन' })
  releaseSave()
  assert.equal((await retry).ok, true)
  assert.equal(store.snapshot().profile?.firstName, 'अनन्या')
  assert.equal(store.snapshot().profile?.lastName, 'सेन')
  assert.equal(store.snapshot().feedback?.tone, 'success')
})

test('address store uses server as default authority for create, set-default, delete, and 20-address limit', async () => {
  let serverAddresses = [
    makeRawAddress({ id: ADDR_1, is_default: true, created_at: '2027-01-01T07:00:00+00:00' }),
  ]

  const store = createCustomerAccountStore(createAccountClient(async (url, init) => {
    const path = String(url)
    const method = init?.method ?? 'GET'
    if (path.endsWith('/addresses') && method === 'GET') {
      return Response.json({ addresses: serverAddresses })
    }
    if (path.endsWith('/addresses') && method === 'POST') {
      const created = makeRawAddress({ id: ADDR_2, city: 'Pune', is_default: true, created_at: '2027-01-01T08:00:00+00:00' })
      serverAddresses = [created, { ...serverAddresses[0], is_default: false }]
      return Response.json(created, { status: 201 })
    }
    if (path.endsWith(`/addresses/${ADDR_1}/default`) && method === 'PATCH') {
      serverAddresses = [
        { ...serverAddresses[1], is_default: true },
        { ...serverAddresses[0], is_default: false },
      ]
      return Response.json(serverAddresses[0])
    }
    if (path.endsWith(`/addresses/${ADDR_1}`) && method === 'DELETE') {
      // Server promotes ADDR_2 as replacement default.
      serverAddresses = [{ ...serverAddresses[1], is_default: true }]
      return new Response(null, { status: 204 })
    }
    return Response.json(rawProfileA)
  }))

  store.bindCustomer(CUST_A)
  await store.loadAddresses()
  assert.equal(store.snapshot().addresses.length, 1)

  assert.equal((await store.createAddress(validDraft)).ok, true)
  assert.equal(store.snapshot().addresses[0].id, ADDR_2)
  assert.equal(store.snapshot().addresses[0].isDefault, true)
  assert.equal(store.snapshot().addresses[1].isDefault, false)

  assert.equal((await store.setDefaultAddress(ADDR_1)).ok, true)
  assert.equal(store.snapshot().addresses[0].id, ADDR_1)
  assert.equal(store.snapshot().addresses[0].isDefault, true)

  assert.equal((await store.deleteAddress(ADDR_1)).ok, true)
  assert.equal(store.snapshot().addresses.length, 1)
  assert.equal(store.snapshot().addresses[0].id, ADDR_2)
  assert.equal(store.snapshot().addresses[0].isDefault, true)

  // Client-side limit guard at 20 addresses.
  serverAddresses = Array.from({ length: MAX_SAVED_ADDRESSES }, (_, i) =>
    makeRawAddress({
      id: `11111111-2222-4333-8444-${String(i + 1).padStart(12, '0')}`,
      is_default: i === 0,
    }),
  )
  await store.loadAddresses(true)
  const blocked = await store.createAddress(validDraft)
  assert.equal(blocked.ok, false)
  assert.equal(blocked.code, 'address_limit')
})

test('customer switch, stale request cancellation, session expiry, and delete-refresh failure stay isolated', async () => {
  let unauthorizedCalls = 0
  let releaseOldProfile!: (response: Response) => void
  let failDeleteRefresh = false

  const store = createCustomerAccountStore(createAccountClient(async (url, init) => {
    const path = String(url)
    if (path.endsWith('/profile')) {
      return new Promise<Response>(resolve => { releaseOldProfile = resolve })
    }
    if (path.endsWith('/addresses') && (init?.method ?? 'GET') === 'GET') {
      if (failDeleteRefresh) return new Response(null, { status: 503 })
      return Response.json({ addresses: [makeRawAddress()] })
    }
    if (init?.method === 'DELETE') {
      failDeleteRefresh = true
      return new Response(null, { status: 204 })
    }
    return new Response(null, { status: 401 })
  }), {
    onUnauthorized: () => { unauthorizedCalls++ },
  })

  // Late response from Customer A cannot overwrite Customer B.
  store.bindCustomer(CUST_A)
  const staleA = store.loadProfile()
  store.bindCustomer(CUST_B)
  assert.equal(store.snapshot().customerId, CUST_B)
  assert.equal(store.snapshot().profile, null)
  releaseOldProfile(Response.json(rawProfileA))
  await staleA
  assert.equal(store.snapshot().profile, null)

  // Delete succeeds (204) but follow-up GET fails -> never invents a replacement default.
  await store.loadAddresses()
  const deleted = await store.deleteAddress(ADDR_1)
  assert.equal(deleted.ok, true)
  assert.equal(store.snapshot().addressesStatus, 'error')
  assert.equal(store.snapshot().addresses.length, 0)

  // 401 clears private data immediately and triggers session revalidation.
  const expStore = createCustomerAccountStore(createAccountClient(async () => new Response(null, { status: 401 })), {
    onUnauthorized: () => { unauthorizedCalls++ },
  })
  expStore.bindCustomer(CUST_A)
  await expStore.loadProfile()
  assert.equal(expStore.snapshot().customerId, null)
  assert.equal(expStore.snapshot().profile, null)
  assert.equal(expStore.snapshot().addresses.length, 0)
  assert.equal(unauthorizedCalls, 1)

  // Dispose wipes private data on unmount.
  store.dispose()
  assert.equal(store.snapshot().customerId, null)
  assert.equal(store.snapshot().profile, null)
  assert.equal(store.snapshot().addresses.length, 0)
})

test('preview isolation and zero persistent storage in account client and store', () => {
  for (const rel of [
    'src/account/accountApi.ts',
    'src/account/customerAccountStore.ts',
    'src/account/experience/AccountExperience.tsx',
    'src/account/experience/AccountPreviewApp.tsx',
  ]) {
    assert.doesNotMatch(readSrc(rel), /localStorage|sessionStorage|indexedDB|document\.cookie/i, rel)
  }
  assert.doesNotMatch(readSrc('src/account/experience/AccountPreviewApp.tsx'), /accountApi|customerAccountStore|fetch\(/i)
})
