import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { productIdentityKey } from '../commerce/productDetail.ts'
import { useCommerce } from '../commerce/useCommerce.ts'
import { approvedModelMedia } from '../commerce/productPresentation.ts'
import { getProductStudioImage } from '../commerce/studioImages.ts'
import { productCatalogue } from '../products/catalog.ts'
import { guestKey, guestMarkerKey, inspect, money, priceChanged, subtotal, type Item, type Line, type List } from './shopping.ts'
import { formatExactMoney, type ShoppingBagItem, type ShoppingWishlistItem } from './shoppingApi.ts'
import { CustomerOverlay } from '../customerOverlay'
import { shopping, useShopping } from './useShopping.ts'
import './shopping.css'

function BagIcon() {
  return <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinejoin="round">
    <path d="M4 7.5h16L21.5 22h-19ZM8 10V6a4 4 0 0 1 8 0v4" />
  </svg>
}

function GuestEntry({ item, line, announce }: { item: Item; line?: Line; announce: (message: string) => void }) {
  const { reviews, guest } = useShopping()
  const review = reviews.get(productIdentityKey(item))
  const { current, variant, limit, problem } = inspect(item, review)
  const descriptor = productCatalogue.find(product => product.id === item.code && product.storeId === item.store)
  const verified = variant && typeof review === 'object' &&
    (approvedModelMedia(variant.media, descriptor) || approvedModelMedia(review.media, descriptor))
  const image = verified && getProductStudioImage(descriptor)
  const { name, label, sku } = current ?? item
  const units = guest.bag.find(row => row.listingId === item.listingId)?.quantity ?? 0
  const blocked = !limit || units >= limit
  const changed = current && priceChanged(item.seenPrice, current.seenPrice)
  const cost = current?.seenPrice
  const issue = problem ?? (limit && units > limit ? 'Only ' + limit + ' available. Reduce quantity.'
    : blocked ? 'All available units are in your bag.' : null)

  async function increase() {
    if (blocked || !current) return
    announce('')
    const error = await shopping.increase(current, line ? 'bag' : 'saved')
    announce(error ?? (line ? '' : name + ' moved to bag.'))
  }

  return <li className="shopping-entry">
    <div className="shopping-image">{image ? <img src={image} alt="" /> : <span>{item.code}</span>}</div>
    <div className="shopping-details">
      <h3>{name}</h3>
      <div>{label}{sku !== label && ' · ' + sku}</div>
      {cost && <div className="shopping-price">{money(cost)} each</div>}
      {changed && <div className="shopping-note">Price changed since your last selection.</div>}
      {issue && <div className="shopping-note">{issue}</div>}
      <div className="shopping-edit">
        {line ? <div className="shopping-step" role="group" aria-label={'Quantity for ' + name + ', ' + label}>
          <button type="button" disabled={line.quantity <= 1} aria-label="Decrease quantity"
            onClick={() => {
              announce('')
              void shopping.decrease(line)?.then(error => { if (error) announce(error) })
            }}>−</button>
          <output>{line.quantity}</output>
          <button type="button" aria-disabled={blocked} aria-label="Increase quantity" onClick={increase}>+</button>
        </div> : <button type="button" className="shopping-move" aria-disabled={blocked} onClick={increase}>Move to bag</button>}
        <button type="button" className="shopping-remove" onClick={() => {
          void shopping.remove(line ? 'bag' : 'saved', item.listingId).then(error => announce(error ?? name + ' removed.'))
        }}>Remove</button>
      </div>
    </div>
    {line && cost && limit && line.quantity > 1 && line.quantity <= limit && <strong>Line total · {money(cost, BigInt(cost.amount_minor) * BigInt(line.quantity))}</strong>}
  </li>
}

function resolveAuthImage(item: ShoppingBagItem | ShoppingWishlistItem): string | false {
  if (item.status === 'unavailable' || !item.product_code || !item.store || !item.primary_media) return false
  const descriptor = productCatalogue.find(product => product.id === item.product_code && product.storeId === item.store?.slug)
  if (!descriptor) return false
  const verified = approvedModelMedia([item.primary_media], descriptor)
  return verified ? (getProductStudioImage(descriptor) ?? false) : false
}

function AuthBagEntry({ line, busy, announce }: { line: ShoppingBagItem; busy: boolean; announce: (message: string) => void }) {
  const unavailable = line.status === 'unavailable'
  const image = resolveAuthImage(line)
  const title = unavailable ? 'Unavailable item' : (line.name ?? 'Item')
  const available = line.availability?.available_quantity ?? 0
  const maxQty = 20
  const increaseBlocked = busy || unavailable || line.price_changed || line.status === 'out_of_stock' ||
    line.quantity >= maxQty || line.quantity >= available

  const issue = unavailable
    ? 'This item is no longer available. You can remove it or reduce the quantity.'
    : line.status === 'out_of_stock'
      ? 'Currently out of stock.'
      : line.status === 'exceeds_stock'
        ? `Only ${available} available. Reduce quantity.`
        : line.price_changed && line.unit_price
          ? `Price updated from ${formatExactMoney(line.added_unit_price)} to ${formatExactMoney(line.unit_price)}.`
          : available > 0 && line.quantity >= available
            ? 'All available units are in your bag.'
            : null

  async function stepQuantity(delta: number) {
    if (busy) return
    if (delta > 0 && increaseBlocked) return
    if (delta < 0 && line.quantity <= 1) return
    announce('')
    const error = await shopping.updateAuthBagQuantity(line, line.quantity + delta)
    if (error) announce(error)
  }

  async function acceptPrice() {
    if (busy || !line.price_changed || !line.unit_price) return
    announce('')
    const error = await shopping.acceptAuthPriceChange(line)
    if (error) announce(error)
  }

  return <li className="shopping-entry" data-unavailable={unavailable || undefined}>
    <div className="shopping-image">
      {image ? <img src={image} alt="" /> : <span>{unavailable ? '—' : line.product_code}</span>}
    </div>
    <div className="shopping-details">
      <h3>{title}</h3>
      {!unavailable && line.label && <div>{line.label}{line.sku && line.sku !== line.label ? ' · ' + line.sku : ''}</div>}
      {line.unit_price && <div className="shopping-price">{money(line.unit_price)} each</div>}
      {issue && <div className="shopping-note">{issue}</div>}
      {line.price_changed && line.unit_price && (
        <div className="shopping-inline-action">
          <button type="button" className="shopping-accept" disabled={busy} onClick={() => { void acceptPrice() }}>
            Accept updated price ({formatExactMoney(line.unit_price)})
          </button>
        </div>
      )}
      <div className="shopping-edit">
        <div className="shopping-step" role="group" aria-label={unavailable ? 'Quantity for unavailable item' : `Quantity for ${title}, ${line.label ?? ''}`}>
          <button type="button" disabled={busy || line.quantity <= 1} aria-label="Decrease quantity"
            onClick={() => { void stepQuantity(-1) }}>−</button>
          <output>{line.quantity}</output>
          <button type="button" aria-disabled={increaseBlocked} aria-label="Increase quantity"
            onClick={() => { void stepQuantity(1) }}>+</button>
        </div>
        <button type="button" className="shopping-remove" disabled={busy} onClick={() => {
          announce('')
          void shopping.remove('bag', line.listing_id).then(err => {
            announce(err ?? (unavailable ? 'Item removed.' : `${title} removed.`))
          })
        }}>Remove</button>
      </div>
    </div>
    {line.line_total && line.quantity > 1 && line.status !== 'out_of_stock' && (
      <strong>Line total · {formatExactMoney(line.line_total)}</strong>
    )}
  </li>
}

function AuthWishlistEntry({ item, busy, announce }: { item: ShoppingWishlistItem; busy: boolean; announce: (message: string) => void }) {
  const unavailable = item.status === 'unavailable'
  const image = resolveAuthImage(item)
  const title = unavailable ? 'Unavailable item' : (item.name ?? 'Item')
  const blocked = busy || unavailable || item.status === 'out_of_stock'
  const issue = unavailable
    ? 'This item is no longer available.'
    : item.status === 'out_of_stock'
      ? 'Currently out of stock.'
      : null

  async function moveToBag() {
    if (blocked) return
    announce('')
    const error = await shopping.moveAuthWishlistToBag(item.listing_id, title)
    if (error) announce(error)
  }

  return <li className="shopping-entry" data-unavailable={unavailable || undefined}>
    <div className="shopping-image">
      {image ? <img src={image} alt="" /> : <span>{unavailable ? '—' : item.product_code}</span>}
    </div>
    <div className="shopping-details">
      <h3>{title}</h3>
      {!unavailable && item.label && <div>{item.label}{item.sku && item.sku !== item.label ? ' · ' + item.sku : ''}</div>}
      {item.unit_price && <div className="shopping-price">{money(item.unit_price)} each</div>}
      {issue && <div className="shopping-note">{issue}</div>}
      <div className="shopping-edit">
        <button type="button" className="shopping-move" aria-disabled={blocked} onClick={() => { void moveToBag() }}>
          Move to bag
        </button>
        <button type="button" className="shopping-remove" disabled={busy} onClick={() => {
          announce('')
          void shopping.remove('saved', item.listing_id).then(err => {
            announce(err ?? (unavailable ? 'Item removed.' : `${title} removed.`))
          })
        }}>Remove</button>
      </div>
    </div>
  </li>
}

function AuthLoadingSkeleton() {
  return <div className="shopping-skeleton-list" aria-busy="true">
    <p className="shopping-sr-only" role="status">Loading your shopping list…</p>
    {[0, 1].map(row => (
      <div className="shopping-skeleton-row" key={row} aria-hidden="true">
        <div className="shopping-skeleton-thumb shopping-skeleton" />
        <div className="shopping-skeleton-lines">
          <div className="shopping-skeleton-line shopping-skeleton-title shopping-skeleton" />
          <div className="shopping-skeleton-line shopping-skeleton-meta shopping-skeleton" />
          <div className="shopping-skeleton-line shopping-skeleton-price shopping-skeleton" />
        </div>
      </div>
    ))}
  </div>
}

export function ShoppingButton({ onOpen, onShop }: { onOpen: (open: boolean) => void; onShop: () => void }) {
  const { refresh: catalogue } = useCommerce()
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const pointer = useRef(false)
  const onOpenRef = useRef(onOpen)
  const visible = useContext(CustomerOverlay) === 'bag'
  const [list, setList] = useState<List>('bag')
  const version = shopping.sessionVersion()
  const [notice, setNotice] = useState({ text: '', version })
  const message = notice.version === version ? notice.text : ''
  const announce = (text: string) => {
    if (shopping.sessionVersion() === version) setNotice({ text, version })
  }
  const state = useShopping()
  const { mode, guest, reviews, warning, auth } = state

  const isAuthMode = mode === 'auth-loading' || mode === 'auth-ready' || mode === 'auth-error'
  const isChecking = mode === 'checking' || mode === 'auth-loading'
  const bag = list === 'bag'

  const guestBagCount = guest.bag.reduce((total, line) => total + BigInt(line.quantity), 0n)
  const guestWishlistCount = guest.saved.length

  const displayBagCount: bigint | null = isAuthMode
    ? (mode === 'auth-ready' && auth.snapshot ? BigInt(auth.snapshot.summary.bag_unit_count) : null)
    : (mode === 'checking' ? null : guestBagCount)
  const displayWishlistCount: number | null = isAuthMode
    ? (mode === 'auth-ready' && auth.snapshot ? auth.snapshot.summary.wishlist_count : null)
    : (mode === 'checking' ? null : guestWishlistCount)

  const checkingGuest = !isAuthMode && (bag ? guest.bag : guest.saved)
    .some(item => reviews.get(productIdentityKey(item)) === 'checking')
  const guestTotal = !isAuthMode && visible && bag ? subtotal(guest.bag, reviews) : null
  const authSubtotal = mode === 'auth-ready' && auth.snapshot?.summary.subtotal
    ? formatExactMoney(auth.snapshot.summary.subtotal)
    : null
  const authBusy = auth.pending || auth.merge.state === 'merging'

  const entriesCount = isAuthMode
    ? (mode === 'auth-ready' && auth.snapshot
        ? (bag ? auth.snapshot.bag.length : auth.snapshot.wishlist.length)
        : 0)
    : guest[list].length

  const badgeLabel = displayBagCount !== null
    ? (displayBagCount > 99n ? '99+' : String(displayBagCount))
    : null
  const triggerAria = displayBagCount !== null && displayWishlistCount !== null
    ? `Shopping bag, ${displayBagCount} items. Wishlist, ${displayWishlistCount} saved`
    : 'Shopping bag and wishlist'

  useLayoutEffect(() => {
    onOpenRef.current = onOpen
  })

  useLayoutEffect(() => {
    // Removing or moving a focused row also removes its button.
    if (dialog.current?.open && document.activeElement === document.body) {
      dialog.current.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus({ preventScroll: true })
    }
  }, [entriesCount, list])

  useEffect(() => {
    const close = () => dialog.current?.close()
    const refreshIfOpen = () => {
      if (!dialog.current?.open || document.hidden) return
      if (catalogue.isOnline()) shopping.refresh(true, false)
      else shopping.offline()
    }
    const handleOnline = () => {
      if (catalogue.isOnline()) shopping.markOnline()
    }
    const unsubscribe = catalogue.subscribe(event => {
      if (event === 'offline') shopping.offline()
      else if (dialog.current?.open) shopping.refresh(false, false)
    })
    const sync = (event: StorageEvent) => {
      if (event.key === guestKey || event.key === guestMarkerKey || event.key === null) {
        shopping.restore(true)
        refreshIfOpen()
      }
    }
    const openFromOverlay = (event: Event) => {
      const detail = (event as CustomEvent<List>).detail
      const targetList: List = detail === 'saved' ? 'saved' : 'bag'
      pointer.current = false
      setList(targetList)
      setNotice({ text: '', version: shopping.sessionVersion() })
      if (catalogue.isOnline()) shopping.refresh(true, true)
      else shopping.offline()
      onOpenRef.current(true)
      if (!dialog.current?.open) dialog.current?.showModal()
    }
    window.addEventListener('storage', sync)
    window.addEventListener('hashchange', close)
    window.addEventListener('focus', refreshIfOpen)
    window.addEventListener('online', handleOnline)
    document.addEventListener('visibilitychange', refreshIfOpen)
    window.addEventListener('mallverse:open-shopping', openFromOverlay)
    return () => {
      window.removeEventListener('storage', sync)
      window.removeEventListener('hashchange', close)
      window.removeEventListener('focus', refreshIfOpen)
      window.removeEventListener('online', handleOnline)
      document.removeEventListener('visibilitychange', refreshIfOpen)
      window.removeEventListener('mallverse:open-shopping', openFromOverlay)
      unsubscribe()
    }
  }, [catalogue])

  function refresh(forceAuth = true) {
    announce('')
    shopping.clearFeedback()
    if (catalogue.isOnline()) shopping.refresh(true, forceAuth)
    else shopping.offline()
  }

  function restoreFocus() {
    onOpen(false)
    trigger.current?.focus({ preventScroll: true })
    if (pointer.current && document.querySelector('.mall-view[data-inspection="walking"]')) {
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>('.store-tour, .mall-stage canvas[tabindex]')?.focus({ preventScroll: true })
      })
    }
  }

  const feedbackText = message || (isAuthMode ? auth.feedback?.message : '') || ''
  const feedbackTone = message ? 'info' : (isAuthMode ? (auth.feedback?.tone ?? 'info') : 'info')
  const showMergeStrip = isAuthMode && mode === 'auth-ready' && (
    auth.merge.state !== 'idle' || !!auth.merge.message
  )

  return <>
    <button ref={trigger} className="bag-trigger" type="button" aria-haspopup="dialog"
      aria-label={triggerAria} title="Shopping bag & wishlist"
      onClick={event => {
        pointer.current = event.detail > 0
        if (displayBagCount === 0n && (displayWishlistCount ?? 0) > 0) setList('saved')
        else if (!isAuthMode && !guest.bag.length && guest.saved.length) setList('saved')
        else setList('bag')
        refresh(auth.status !== 'loading')
        onOpen(true)
        dialog.current?.showModal()
      }}>
      <BagIcon />
      {badgeLabel !== null && displayBagCount !== null && displayBagCount > 0n && (
        <span key={badgeLabel}>{badgeLabel}</span>
      )}
    </button>
    {createPortal(<dialog ref={dialog} className="shopping-drawer" aria-label="Shopping bag and wishlist"
      onClose={restoreFocus} onKeyDown={event => event.stopPropagation()}
      onClick={event => { if (event.target === dialog.current) dialog.current.close() }}>
      <div className="shopping-sheet">
        <header>
          <div className="shopping-heading">
            <span>MallVerse</span>
            <button type="button" aria-label="Close shopping bag" onClick={() => dialog.current?.close()}>×</button>
          </div>
          <div className="shopping-switch" role="group" aria-label="Shopping lists">
            <button type="button" aria-pressed={bag} onClick={() => { setList('bag'); announce('') }}>
              Shopping bag <sup>{displayBagCount === null ? '—' : String(displayBagCount)}</sup>
            </button>
            <button type="button" aria-pressed={!bag} onClick={() => { setList('saved'); announce('') }}>
              Wishlist <sup>{displayWishlistCount === null ? '—' : String(displayWishlistCount)}</sup>
            </button>
          </div>
        </header>

        {visible && <div className="shopping-body" key={list}>
          {!isAuthMode && warning && <p className="shopping-note" role="alert">{warning}</p>}
          {isAuthMode && auth.offline && (
            <p className="shopping-note" role="status">Offline. Showing your last confirmed account list.</p>
          )}
          {showMergeStrip && (
            <div className="shopping-sync-banner" role="status">
              <p>{auth.merge.message}</p>
              {(auth.merge.canRetrySameOperation || auth.merge.canStartFreshMerge || auth.merge.canDismiss) && (
                <div className="shopping-sync-actions">
                  {auth.merge.canRetrySameOperation && (
                    <button type="button" className="shopping-accept" disabled={authBusy}
                      onClick={() => { void shopping.retryMerge().then(error => { if (error) announce(error) }) }}>
                      Retry sync
                    </button>
                  )}
                  {auth.merge.canStartFreshMerge && (
                    <button type="button" className="shopping-accept" disabled={authBusy}
                      onClick={() => { void shopping.startExplicitMerge().then(error => { if (error) announce(error) }) }}>
                      Merge into account
                    </button>
                  )}
                  {auth.merge.canDismiss && (
                    <button type="button" className="shopping-remove" disabled={auth.merge.state === 'merging'}
                      onClick={() => shopping.dismissMergeBanner()}>
                      Dismiss
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          {mode === 'auth-ready' && !showMergeStrip && auth.merge.guestBagCount + auth.merge.guestWishlistCount > 0 && (
            <button type="button" className="shopping-accept" onClick={shopping.showMergeBanner}>Review browser items</button>
          )}
          {isAuthMode && auth.pendingRetryOp && (
            <div className="shopping-sync-banner" role="alert">
              <p>{auth.pendingRetryOp.message}</p>
              <div className="shopping-sync-actions">
                <button type="button" className="shopping-accept" disabled={authBusy}
                  onClick={() => { void shopping.retryPendingProtectedOp().then(error => { if (error) announce(error) }) }}>
                  Retry
                </button>
                <button type="button" className="shopping-remove" disabled={authBusy}
                  onClick={() => shopping.dismissPendingRetryOp()}>
                  Refresh
                </button>
              </div>
            </div>
          )}
          <div role={feedbackTone === 'warning' ? 'alert' : 'status'} className="shopping-message" data-tone={feedbackTone}>
            {feedbackText}
          </div>

          {isChecking ? (
            <AuthLoadingSkeleton />
          ) : mode === 'auth-error' ? (
            <div className="shopping-empty">
              <BagIcon />
              <h2>Couldn’t load your {bag ? 'bag' : 'wishlist'}</h2>
              <p>{auth.error ?? 'Check your connection and try again.'}</p>
              <button type="button" className="shopping-retry-btn" onClick={() => refresh()}>Try again</button>
            </div>
          ) : isAuthMode && auth.snapshot ? (
            entriesCount === 0 ? (
              <div className="shopping-empty">
                <BagIcon />
                <h2>{bag ? 'Your bag is empty' : 'Your wishlist is empty'}</h2>
                <p>{bag ? 'Choose a variant in the boutique or at a NexTech display to add your first item.'
                  : 'Select Save on a product to keep your favourite variant here.'}</p>
                <a href="#catalogue" onClick={() => { dialog.current?.close(); onShop() }}>Browse the boutique ↗</a>
              </div>
            ) : (
              <ul aria-label={bag ? 'Bag items' : 'Saved items'} aria-busy={authBusy || undefined}>
                {bag
                  ? auth.snapshot.bag.map(line => (
                      <AuthBagEntry key={line.listing_id} line={line} busy={authBusy} announce={announce} />
                    ))
                  : auth.snapshot.wishlist.map(item => (
                      <AuthWishlistEntry key={item.listing_id} item={item} busy={authBusy} announce={announce} />
                    ))}
              </ul>
            )
          ) : entriesCount === 0 ? (
            <div className="shopping-empty">
              <BagIcon />
              <h2>{bag ? 'Your bag is empty' : 'Your wishlist is empty'}</h2>
              <p>{bag ? 'Choose a variant in the boutique or at a NexTech display to add your first item.'
                : 'Select Save on a product to keep your favourite variant here.'}</p>
              <a href="#catalogue" onClick={() => { dialog.current?.close(); onShop() }}>Browse the boutique ↗</a>
            </div>
          ) : (
            <ul aria-label={bag ? 'Bag items' : 'Saved items'}>
              {guest[list].map((item, index) => (
                <GuestEntry key={item.listingId} item={item}
                  line={bag ? guest.bag[index] : undefined} announce={announce} />
              ))}
            </ul>
          )}
        </div>}

        {visible && entriesCount > 0 && !isChecking && mode !== 'auth-error' && <footer>
          {bag && <div className="shopping-total" aria-live="polite">
            <span>{isAuthMode ? 'Subtotal (estimate)' : 'Subtotal'}</span>
            <strong>{isAuthMode
              ? (authSubtotal ?? (auth.syncing ? 'Checking…' : 'Unavailable'))
              : (guestTotal ?? (checkingGuest ? 'Checking…' : 'Unavailable'))}</strong>
          </div>}
          {bag && (isAuthMode ? (!authSubtotal && !auth.syncing) : (!guestTotal && !checkingGuest)) && (
            <p>All items must be available and priced in the same currency for a subtotal.</p>
          )}
          <div className="shopping-foot">
            <span>{isAuthMode
              ? (bag ? 'Not reserved. Totals confirmed at checkout.' : 'Synced with your account.')
              : (bag ? 'Adding items doesn’t reserve stock.' : warning ? 'Guest wishlist' : 'Saved in this browser.')}</span>
            <button type="button" disabled={isAuthMode ? (auth.syncing || authBusy) : checkingGuest} onClick={() => refresh()}>
              Refresh
            </button>
          </div>
        </footer>}
      </div>
    </dialog>, document.body)}
  </>
}
