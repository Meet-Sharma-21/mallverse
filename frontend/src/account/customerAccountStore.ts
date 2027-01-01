import {
  buildAddressCreatePayload,
  buildAddressPatchPayload,
  buildProfilePatch,
  MAX_SAVED_ADDRESSES,
  type AccountApiClient,
  type AccountErrorCode,
  type CustomerProfile,
} from './accountApi.ts'
import type { AddressDraft, ProfileDraft, SavedAddress } from './experience/accountModel.ts'

export type ResourceStatus = 'idle' | 'loading' | 'ready' | 'error'
export type PendingMutation =
  | null
  | 'profile'
  | 'address-create'
  | 'address-update'
  | 'address-delete'
  | 'address-default'

export type AccountFeedback = Readonly<{
  scope: 'profile' | 'addresses'
  tone: 'info' | 'warning' | 'success'
  message: string
}>

export type CustomerAccountSnapshot = Readonly<{
  customerId: string | null
  profileStatus: ResourceStatus
  profile: CustomerProfile | null
  profileError?: string
  addressesStatus: ResourceStatus
  addresses: readonly SavedAddress[]
  addressesError?: string
  pendingMutation: PendingMutation
  mutatingAddressId: string | null
  feedback?: AccountFeedback
}>

export type MutationOutcome = Readonly<{
  ok: boolean
  unchanged?: boolean
  code?: AccountErrorCode
  message?: string
}>

const emptyAddresses: readonly SavedAddress[] = []

function emptySnapshot(customerId: string | null): CustomerAccountSnapshot {
  return {
    customerId,
    profileStatus: 'idle',
    profile: null,
    profileError: undefined,
    addressesStatus: 'idle',
    addresses: emptyAddresses,
    addressesError: undefined,
    pendingMutation: null,
    mutatingAddressId: null,
    feedback: undefined,
  }
}

export function createCustomerAccountStore(
  client: AccountApiClient,
  options: { onUnauthorized?: () => void } = {},
) {
  let state: CustomerAccountSnapshot = emptySnapshot(null)
  const listeners = new Set<() => void>()
  let generation = 0
  let profileReqId = 0
  let addressesReqId = 0
  let profileController: AbortController | null = null
  let addressesController: AbortController | null = null
  let mutationController: AbortController | null = null
  let profilePromise: Promise<void> | null = null
  let addressesPromise: Promise<void> | null = null

  function publish(next: CustomerAccountSnapshot) {
    state = next
    for (const listener of listeners) listener()
  }

  function update(patch: Partial<CustomerAccountSnapshot>) {
    publish({ ...state, ...patch })
  }

  function abortReadsInternal() {
    profileReqId++
    addressesReqId++
    profileController?.abort()
    profileController = null
    addressesController?.abort()
    addressesController = null
    profilePromise = null
    addressesPromise = null
  }

  function abortAllInternal() {
    abortReadsInternal()
    mutationController?.abort()
    mutationController = null
  }

  function resetCustomer(nextCustomerId: string | null) {
    generation++
    abortAllInternal()
    publish(emptySnapshot(nextCustomerId))
  }

  function handleUnauthorized(expectedGen: number) {
    if (expectedGen !== generation) return
    resetCustomer(null)
    options.onUnauthorized?.()
  }

  function isCurrent(expectedGen: number, controller: AbortController): boolean {
    return expectedGen === generation && !controller.signal.aborted
  }

  function loadProfile(force = false): Promise<void> {
    if (!state.customerId) return Promise.resolve()
    if (profilePromise && !force) return profilePromise
    if (state.profileStatus === 'ready' && !force) return Promise.resolve()

    if (force) {
      profileController?.abort()
      profilePromise = null
    }

    const gen = generation
    const reqId = ++profileReqId
    const controller = new AbortController()
    profileController = controller

    const showLoading = state.profile === null
    if (showLoading) {
      update({ profileStatus: 'loading', profileError: undefined })
    } else if (state.profileError) {
      update({ profileError: undefined })
    }

    const task = client.getProfile(controller.signal).then(result => {
      if (gen !== generation || reqId !== profileReqId) return
      if (result.ok) {
        if (result.data.id !== state.customerId) {
          handleUnauthorized(gen)
          return
        }
        update({
          profileStatus: 'ready',
          profile: result.data,
          profileError: undefined,
        })
        return
      }
      if (result.code === 'aborted') return
      if (result.code === 'unauthorized') {
        handleUnauthorized(gen)
        return
      }
      update({
        profileStatus: 'error',
        profileError: result.message,
      })
    }).finally(() => {
      if (gen === generation && reqId === profileReqId) {
        profileController = null
        profilePromise = null
      }
    })

    profilePromise = task
    return task
  }

  function loadAddresses(force = false): Promise<void> {
    if (!state.customerId) return Promise.resolve()
    if (addressesPromise && !force) return addressesPromise
    if (state.addressesStatus === 'ready' && !force) return Promise.resolve()

    if (force) {
      addressesController?.abort()
      addressesPromise = null
    }

    const gen = generation
    const reqId = ++addressesReqId
    const controller = new AbortController()
    addressesController = controller

    const showLoading = state.addressesStatus === 'idle' || state.addressesStatus === 'error'
    if (showLoading) {
      update({ addressesStatus: 'loading', addressesError: undefined })
    } else if (state.addressesError) {
      update({ addressesError: undefined })
    }

    const task = client.listAddresses(controller.signal).then(result => {
      if (gen !== generation || reqId !== addressesReqId) return
      if (result.ok) {
        update({
          addressesStatus: 'ready',
          addresses: result.data,
          addressesError: undefined,
        })
        return
      }
      if (result.code === 'aborted') return
      if (result.code === 'unauthorized') {
        handleUnauthorized(gen)
        return
      }
      update({
        addressesStatus: 'error',
        addressesError: result.message,
      })
    }).finally(() => {
      if (gen === generation && reqId === addressesReqId) {
        addressesController = null
        addressesPromise = null
      }
    })

    addressesPromise = task
    return task
  }

  function beginMutation(kind: Exclude<PendingMutation, null>, addressId: string | null = null) {
    if (!state.customerId || state.pendingMutation) return null
    const gen = generation
    const controller = new AbortController()
    mutationController = controller
    update({
      pendingMutation: kind,
      mutatingAddressId: addressId,
      feedback: undefined,
    })
    return { gen, controller }
  }

  function finishMutation(gen: number, controller: AbortController) {
    if (gen === generation && mutationController === controller) {
      mutationController = null
      update({ pendingMutation: null, mutatingAddressId: null })
    }
  }

  async function revalidateAddressesAfterMutation(
    gen: number,
    controller: AbortController,
  ): Promise<{ ok: true } | { ok: false; unauthorized: boolean; aborted: boolean }> {
    addressesController?.abort()
    addressesPromise = null
    const reqId = ++addressesReqId
    const result = await client.listAddresses(controller.signal)
    if (gen !== generation || reqId !== addressesReqId) {
      return { ok: false, unauthorized: false, aborted: true }
    }
    if (result.ok) {
      update({
        addressesStatus: 'ready',
        addresses: result.data,
        addressesError: undefined,
      })
      return { ok: true }
    }
    if (result.code === 'unauthorized') {
      handleUnauthorized(gen)
      return { ok: false, unauthorized: true, aborted: false }
    }
    if (result.code === 'aborted') {
      return { ok: false, unauthorized: false, aborted: true }
    }
    return { ok: false, unauthorized: false, aborted: false }
  }

  return {
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    bindCustomer(customerId: string | null) {
      if (state.customerId === customerId) return
      resetCustomer(customerId)
    },

    refreshForOpen() {
      if (!state.customerId) return
      if (state.pendingMutation !== 'profile') {
        void loadProfile(true)
      }
      if (!state.pendingMutation || state.pendingMutation === 'profile') {
        void loadAddresses(true)
      }
    },

    loadProfile,
    loadAddresses,

    abortReads() {
      abortReadsInternal()
      if (!state.customerId) return
      update({
        feedback: undefined,
        ...(state.profileStatus === 'loading' && !state.profile ? { profileStatus: 'idle' } : {}),
        ...(state.addressesStatus === 'loading' ? { addressesStatus: 'idle' } : {}),
      })
    },

    clearFeedback() {
      if (state.feedback) update({ feedback: undefined })
    },

    dispose() {
      resetCustomer(null)
    },

    async saveProfile(draft: ProfileDraft): Promise<MutationOutcome> {
      if (!state.customerId || state.profileStatus !== 'ready' || !state.profile) {
        return { ok: false, code: 'unavailable', message: 'Wait for your profile to finish loading before saving.' }
      }
      if (state.pendingMutation) {
        return { ok: false, message: 'Another update is already in progress.' }
      }
      const patch = buildProfilePatch(state.profile, draft)
      if (!patch) {
        update({ feedback: undefined })
        return { ok: true, unchanged: true }
      }

      const started = beginMutation('profile')
      if (!started) return { ok: false, message: 'Another update is already in progress.' }
      const { gen, controller } = started
      try {
        const result = await client.updateProfile(patch, controller.signal)
        if (!isCurrent(gen, controller)) return { ok: false, code: 'aborted' }
        if (result.ok) {
          if (result.data.id !== state.customerId) {
            handleUnauthorized(gen)
            return { ok: false, code: 'unauthorized' }
          }
          update({
            profileStatus: 'ready',
            profile: result.data,
            profileError: undefined,
            feedback: {
              scope: 'profile',
              tone: 'success',
              message: 'Personal details saved.',
            },
          })
          return { ok: true }
        }
        if (result.code === 'aborted') return { ok: false, code: 'aborted' }
        if (result.code === 'unauthorized') {
          handleUnauthorized(gen)
          return { ok: false, code: 'unauthorized', message: result.message }
        }
        update({
          feedback: {
            scope: 'profile',
            tone: 'warning',
            message: result.message,
          },
        })
        return { ok: false, code: result.code, message: result.message }
      } finally {
        finishMutation(gen, controller)
      }
    },

    async createAddress(draft: AddressDraft): Promise<MutationOutcome> {
      if (!state.customerId || state.addressesStatus !== 'ready') {
        return { ok: false, code: 'unavailable', message: 'Wait for your saved addresses to finish loading.' }
      }
      if (state.pendingMutation) {
        return { ok: false, message: 'Another update is already in progress.' }
      }
      if (state.addresses.length >= MAX_SAVED_ADDRESSES) {
        const message = `You can save up to ${MAX_SAVED_ADDRESSES} delivery addresses. Remove one before adding another.`
        update({ feedback: { scope: 'addresses', tone: 'warning', message } })
        return { ok: false, code: 'address_limit', message }
      }

      const started = beginMutation('address-create')
      if (!started) return { ok: false, message: 'Another update is already in progress.' }
      const { gen, controller } = started
      const isFirst = state.addresses.length === 0
      try {
        const result = await client.createAddress(buildAddressCreatePayload(draft, isFirst), controller.signal)
        if (!isCurrent(gen, controller)) return { ok: false, code: 'aborted' }
        if (!result.ok) {
          if (result.code === 'aborted') return { ok: false, code: 'aborted' }
          if (result.code === 'unauthorized') {
            handleUnauthorized(gen)
            return { ok: false, code: 'unauthorized', message: result.message }
          }
          if (result.code === 'address_limit') {
            await revalidateAddressesAfterMutation(gen, controller)
            if (gen !== generation) return { ok: false, code: 'aborted' }
          }
          update({ feedback: { scope: 'addresses', tone: 'warning', message: result.message } })
          return { ok: false, code: result.code, message: result.message }
        }

        const created = result.data
        const synced = await revalidateAddressesAfterMutation(gen, controller)
        if (gen !== generation) return { ok: false, code: 'aborted' }
        if (!synced.ok && (synced.unauthorized || synced.aborted)) {
          return { ok: false, code: synced.unauthorized ? 'unauthorized' : 'aborted' }
        }
        if (!synced.ok) {
          const prior = created.isDefault
            ? state.addresses.map(item => ({ ...item, isDefault: false }))
            : state.addresses
          update({
            addressesStatus: 'ready',
            addresses: created.isDefault ? [created, ...prior] : [...prior, created],
          })
        }
        update({
          feedback: {
            scope: 'addresses',
            tone: 'success',
            message: 'Delivery address saved.',
          },
        })
        return { ok: true }
      } finally {
        finishMutation(gen, controller)
      }
    },

    async updateAddress(id: string, draft: AddressDraft): Promise<MutationOutcome> {
      if (!state.customerId || state.addressesStatus !== 'ready') {
        return { ok: false, code: 'unavailable', message: 'Wait for your saved addresses to finish loading.' }
      }
      if (state.pendingMutation) {
        return { ok: false, message: 'Another update is already in progress.' }
      }
      const existing = state.addresses.find(item => item.id === id)
      if (!existing) {
        const message = 'That saved address is no longer available. Your list has been refreshed.'
        update({ feedback: { scope: 'addresses', tone: 'warning', message } })
        return { ok: false, code: 'not_found', message }
      }
      const patch = buildAddressPatchPayload(existing, draft)
      if (!patch) {
        update({ feedback: undefined })
        return { ok: true, unchanged: true }
      }

      const started = beginMutation('address-update', id)
      if (!started) return { ok: false, message: 'Another update is already in progress.' }
      const { gen, controller } = started
      try {
        const result = await client.updateAddress(id, patch, controller.signal)
        if (!isCurrent(gen, controller)) return { ok: false, code: 'aborted' }
        if (!result.ok) {
          if (result.code === 'aborted') return { ok: false, code: 'aborted' }
          if (result.code === 'unauthorized') {
            handleUnauthorized(gen)
            return { ok: false, code: 'unauthorized', message: result.message }
          }
          if (result.code === 'not_found') {
            await revalidateAddressesAfterMutation(gen, controller)
            if (gen !== generation) return { ok: false, code: 'aborted' }
          }
          update({ feedback: { scope: 'addresses', tone: 'warning', message: result.message } })
          return { ok: false, code: result.code, message: result.message }
        }

        const updated = result.data
        const synced = await revalidateAddressesAfterMutation(gen, controller)
        if (gen !== generation) return { ok: false, code: 'aborted' }
        if (!synced.ok && (synced.unauthorized || synced.aborted)) {
          return { ok: false, code: synced.unauthorized ? 'unauthorized' : 'aborted' }
        }
        if (!synced.ok) {
          update({
            addressesStatus: 'ready',
            addresses: state.addresses.map(item => (item.id === updated.id ? updated : item)),
          })
        }
        update({
          feedback: {
            scope: 'addresses',
            tone: 'success',
            message: 'Delivery address updated.',
          },
        })
        return { ok: true }
      } finally {
        finishMutation(gen, controller)
      }
    },

    async setDefaultAddress(id: string): Promise<MutationOutcome> {
      if (!state.customerId || state.addressesStatus !== 'ready') {
        return { ok: false, code: 'unavailable', message: 'Wait for your saved addresses to finish loading.' }
      }
      if (state.pendingMutation) {
        return { ok: false, message: 'Another update is already in progress.' }
      }
      const existing = state.addresses.find(item => item.id === id)
      if (!existing) {
        const message = 'That saved address is no longer available. Your list has been refreshed.'
        update({ feedback: { scope: 'addresses', tone: 'warning', message } })
        return { ok: false, code: 'not_found', message }
      }
      if (existing.isDefault) return { ok: true, unchanged: true }

      const started = beginMutation('address-default', id)
      if (!started) return { ok: false, message: 'Another update is already in progress.' }
      const { gen, controller } = started
      try {
        const result = await client.setDefaultAddress(id, controller.signal)
        if (!isCurrent(gen, controller)) return { ok: false, code: 'aborted' }
        if (!result.ok) {
          if (result.code === 'aborted') return { ok: false, code: 'aborted' }
          if (result.code === 'unauthorized') {
            handleUnauthorized(gen)
            return { ok: false, code: 'unauthorized', message: result.message }
          }
          if (result.code === 'not_found') {
            await revalidateAddressesAfterMutation(gen, controller)
            if (gen !== generation) return { ok: false, code: 'aborted' }
          }
          update({ feedback: { scope: 'addresses', tone: 'warning', message: result.message } })
          return { ok: false, code: result.code, message: result.message }
        }

        const confirmed = result.data
        const synced = await revalidateAddressesAfterMutation(gen, controller)
        if (gen !== generation) return { ok: false, code: 'aborted' }
        if (!synced.ok && (synced.unauthorized || synced.aborted)) {
          return { ok: false, code: synced.unauthorized ? 'unauthorized' : 'aborted' }
        }
        if (!synced.ok) {
          const rest = state.addresses
            .filter(item => item.id !== confirmed.id)
            .map(item => ({ ...item, isDefault: false }))
          update({
            addressesStatus: 'ready',
            addresses: [confirmed, ...rest],
          })
        }
        update({
          feedback: {
            scope: 'addresses',
            tone: 'success',
            message: 'Default delivery address updated.',
          },
        })
        return { ok: true }
      } finally {
        finishMutation(gen, controller)
      }
    },

    async deleteAddress(id: string): Promise<MutationOutcome> {
      if (!state.customerId || state.addressesStatus !== 'ready') {
        return { ok: false, code: 'unavailable', message: 'Wait for your saved addresses to finish loading.' }
      }
      if (state.pendingMutation) {
        return { ok: false, message: 'Another update is already in progress.' }
      }

      const started = beginMutation('address-delete', id)
      if (!started) return { ok: false, message: 'Another update is already in progress.' }
      const { gen, controller } = started
      try {
        const result = await client.deleteAddress(id, controller.signal)
        if (!isCurrent(gen, controller)) return { ok: false, code: 'aborted' }
        if (!result.ok) {
          if (result.code === 'aborted') return { ok: false, code: 'aborted' }
          if (result.code === 'unauthorized') {
            handleUnauthorized(gen)
            return { ok: false, code: 'unauthorized', message: result.message }
          }
          if (result.code === 'not_found') {
            await revalidateAddressesAfterMutation(gen, controller)
            if (gen !== generation) return { ok: false, code: 'aborted' }
          }
          update({ feedback: { scope: 'addresses', tone: 'warning', message: result.message } })
          return { ok: false, code: result.code, message: result.message }
        }

        const synced = await revalidateAddressesAfterMutation(gen, controller)
        if (gen !== generation) return { ok: false, code: 'aborted' }
        if (!synced.ok && (synced.unauthorized || synced.aborted)) {
          return { ok: false, code: synced.unauthorized ? 'unauthorized' : 'aborted' }
        }
        if (!synced.ok) {
          // Do not guess a replacement default client-side; require server refresh.
          update({
            addressesStatus: 'error',
            addresses: state.addresses.filter(item => item.id !== id),
            addressesError: 'Address removed. Refresh to confirm your default delivery address.',
          })
        } else {
          update({
            feedback: {
              scope: 'addresses',
              tone: 'success',
              message: 'Delivery address removed.',
            },
          })
        }
        return { ok: true }
      } finally {
        finishMutation(gen, controller)
      }
    },
  }
}
