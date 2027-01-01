import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { productIdentityKey } from '../commerce/productDetail.ts'
import { useCommerce } from '../commerce/useCommerce.ts'
import { approvedModelMedia } from '../commerce/productPresentation.ts'
import { getProductStudioImage } from '../commerce/studioImages.ts'
import { productCatalogue } from '../products/catalog.ts'
import { guestKey, inspect, money, priceChanged, subtotal, type Item, type Line, type List } from './shopping.ts'
import { CustomerOverlay } from '../customerOverlay'
import { shopping, useShopping } from './useShopping.ts'
import './shopping.css'

function BagIcon() {
  return <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinejoin="round">
    <path d="M4 7.5h16L21.5 22h-19ZM8 10V6a4 4 0 0 1 8 0v4" />
  </svg>
}

function Entry({ item, line, announce }: { item: Item; line?: Line; announce: (message: string) => void }) {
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
            onClick={() => { announce(''); shopping.decrease(line) }}>−</button>
          <output>{line.quantity}</output>
          <button type="button" aria-disabled={blocked} aria-label="Increase quantity" onClick={increase}>+</button>
        </div> : <button type="button" className="shopping-move" aria-disabled={blocked} onClick={increase}>Move to bag</button>}
        <button type="button" className="shopping-remove" onClick={() => {
          shopping.remove(line ? 'bag' : 'saved', item.listingId)
          announce(name + ' removed.')
        }}>Remove</button>
      </div>
    </div>
    {line && cost && limit && line.quantity > 1 && line.quantity <= limit && <strong>Line total · {money(cost, BigInt(cost.amount_minor) * BigInt(line.quantity))}</strong>}
  </li>
}

export function ShoppingButton({ onOpen, onShop }: { onOpen: (open: boolean) => void; onShop: () => void }) {
  const { refresh: catalogue } = useCommerce()
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const pointer = useRef(false)
  const onOpenRef = useRef(onOpen)
  const visible = useContext(CustomerOverlay) === 'bag'
  const [list, setList] = useState<List>('bag')
  const [message, announce] = useState('')
  const { guest, reviews, warning } = useShopping()
  const count = guest.bag.reduce((total, line) => total + BigInt(line.quantity), 0n)
  const entries = guest[list]
  const bag = list === 'bag'
  const checking = entries.some(item => reviews.get(productIdentityKey(item)) === 'checking')
  const total = visible && bag ? subtotal(guest.bag, reviews) : null

  useLayoutEffect(() => {
    onOpenRef.current = onOpen
  })

  useLayoutEffect(() => {
    // Removing or moving a focused row also removes its button.
    if (dialog.current?.open && document.activeElement === document.body) {
      dialog.current.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus({ preventScroll: true })
    }
  }, [entries])

  useEffect(() => {
    const close = () => dialog.current?.close()
    const refreshIfOpen = () => {
      if (!dialog.current?.open) return
      if (catalogue.isOnline()) shopping.refresh()
      else shopping.offline()
    }
    // Reconnect invalidates the API cache before notifying subscribers.
    // Join the new product request instead of superseding it.
    const unsubscribe = catalogue.subscribe(event => {
      if (event === 'offline') shopping.offline()
      else if (dialog.current?.open) shopping.refresh(false)
    })
    const sync = (event: StorageEvent) => {
      if (event.key === guestKey || event.key === null) {
        shopping.restore()
        refreshIfOpen()
      }
    }
    const openFromOverlay = (event: Event) => {
      const detail = (event as CustomEvent<List>).detail
      const targetList: List = detail === 'saved' ? 'saved' : 'bag'
      pointer.current = false
      setList(targetList)
      announce('')
      if (catalogue.isOnline()) shopping.refresh()
      else shopping.offline()
      onOpenRef.current(true)
      if (!dialog.current?.open) dialog.current?.showModal()
    }
    window.addEventListener('storage', sync)
    window.addEventListener('hashchange', close)
    window.addEventListener('focus', refreshIfOpen)
    window.addEventListener('mallverse:open-shopping', openFromOverlay)
    return () => {
      window.removeEventListener('storage', sync)
      window.removeEventListener('hashchange', close)
      window.removeEventListener('mallverse:open-shopping', openFromOverlay)
      unsubscribe()
      window.removeEventListener('focus', refreshIfOpen)
    }
  }, [catalogue])

  function refresh() {
    announce('')
    if (catalogue.isOnline()) shopping.refresh()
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

  return <>
    <button ref={trigger} className="bag-trigger" type="button" aria-haspopup="dialog"
      aria-label={'Shopping bag, ' + count + ' items. Wishlist, ' + guest.saved.length + ' saved'} title="Shopping bag & wishlist"
      onClick={event => {
        pointer.current = event.detail > 0
        setList(!guest.bag.length && guest.saved.length ? 'saved' : 'bag')
        refresh()
        onOpen(true)
        dialog.current?.showModal()
      }}>
      <BagIcon />
      {count > 0n && <span key={String(count)}>{count > 99n ? '99+' : String(count)}</span>}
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
              Shopping bag <sup>{String(count)}</sup>
            </button>
            <button type="button" aria-pressed={!bag} onClick={() => { setList('saved'); announce('') }}>
              Wishlist <sup>{guest.saved.length}</sup>
            </button>
          </div>
        </header>
        {visible && <div className="shopping-body" key={list}>
          {warning && <p className="shopping-note" role="alert">{warning}</p>}
          <div role="status" className="shopping-message">{message}</div>
          {!entries.length ? <div className="shopping-empty">
            <BagIcon />
            <h2>{bag ? 'Your bag is empty' : 'Your wishlist is empty'}</h2>
            <p>{bag ? 'Choose a variant in the boutique or at a NexTech display to add your first item.'
              : 'Select Save on a product to keep your favourite variant here.'}</p>
            <a href="#catalogue" onClick={() => { dialog.current?.close(); onShop() }}>Browse the boutique ↗</a>
          </div> : <ul aria-label={bag ? 'Bag items' : 'Saved items'}>
            {entries.map((item, index) => <Entry key={item.listingId} item={item}
              line={bag ? guest.bag[index] : undefined} announce={announce} />)}
          </ul>}
        </div>}
        {visible && entries.length > 0 && <footer>
          {bag && <div className="shopping-total" aria-live="polite">
            <span>Subtotal</span>
            <strong>{total ?? (checking ? 'Checking…' : 'Unavailable')}</strong>
          </div>}
          {bag && !total && !checking && <p>All items must be available and priced in the same currency for a subtotal.</p>}
          <div className="shopping-foot">
            <span>{bag ? 'Adding items doesn’t reserve stock.' : warning ? 'Guest wishlist' : 'Saved in this browser.'}</span>
            <button type="button" disabled={checking} onClick={refresh}>Refresh</button>
          </div>
        </footer>}
      </div>
    </dialog>, document.body)}
  </>
}
