import { Component, lazy, Suspense, useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import Collection from './Collection'
import { chapterAt, collectionEnd, collectionExit, storyLength } from './arrivalPath'
import './arrival.css'

const ArrivalScene = lazy(() => import('./ArrivalScene'))

// The architectural still and all navigation stay available without WebGL.
class SceneBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? null : this.props.children }
}

export default function Arrival({ experiences }: {
  experiences: readonly (readonly [string, string])[]
}) {
  const story = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const scroll = useRef(0)
  const [inCollection, setInCollection] = useState(false)
  const chapterLength = useRef(1)
  const lastDepth = useRef(0)
  const lastExit = useRef(0)
  const wake = useRef<(() => void) | null>(null)
  // WebGL reports the position it actually drew. A fast wheel flick or a
  // pending interior load must never get the editorial ahead of the lens.
  const present = useCallback((progress: number, still = false) => {
    const frame = stage.current
    if (!frame) return
    const depth = still ? 0 : Math.max(0, Math.min(1, progress - (collectionEnd - 1)))
    if (lastDepth.current !== depth) {
      lastDepth.current = depth
      frame.style.setProperty('--collection-depth', depth.toFixed(4))
    }
    const exit = still ? 0 : collectionExit(progress)
    const leaving = exit >= 0.6
    const accessChanged = leaving !== (lastExit.current >= 0.6)
    if (lastExit.current !== exit) {
      lastExit.current = exit
      frame.toggleAttribute('data-receding', exit > 0)
      frame.style.setProperty('--collection-exit', exit.toFixed(4))
    }
    const shot = chapterAt(progress)
    // There is no passage footage between the two static fallback images.
    const chapter = still && shot === 'passage' ? (progress < 3 ? 'architecture' : 'atrium') : shot
    if (frame.dataset.chapter === chapter && !accessChanged) return
    const active = chapter === 'collection' && !leaving
    if (!active && frame.querySelector('.collection-showcase')?.contains(document.activeElement)) {
      frame.querySelector<HTMLAnchorElement>('.arrival-actions a')?.focus({ preventScroll: true })
    }
    frame.dataset.chapter = chapter
    frame.toggleAttribute('data-architecture', chapter !== 'arrival')
    frame.toggleAttribute('data-atrium', chapter === 'atrium' || chapter === 'collection' || chapter === 'invitation')
    frame.toggleAttribute('data-collection', chapter === 'collection')
    setInCollection(active)
  }, [])
  const registerWake = useCallback((listener: (() => void) | null) => {
    wake.current = listener
    if (!listener) present(scroll.current, true)
  }, [present])

  useLayoutEffect(() => {
    const track = story.current
    const frame = stage.current
    if (!track || !frame) return
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => {
      const progress = Math.min(storyLength, Math.max(0, window.scrollY / chapterLength.current))
      scroll.current = progress
      frame.toggleAttribute('data-scrolled', progress > 0.08)
      if (wake.current && !reducedMotion.matches) wake.current()
      else present(progress, true)
    }
    const measure = () => {
      chapterLength.current = Math.max(1, (track.offsetHeight - frame.offsetHeight) / storyLength)
      update()
    }
    const observer = new ResizeObserver(measure)
    observer.observe(track)
    observer.observe(frame)
    measure()
    window.addEventListener('scroll', update, { passive: true })
    reducedMotion.addEventListener('change', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', update)
      reducedMotion.removeEventListener('change', update)
    }
  }, [present])

  return (
    <div className="arrival-story" ref={story} style={{ '--story-length': storyLength } as CSSProperties}>
      <div className="arrival" ref={stage}>
        <div className="arrival-view" aria-hidden="true">
          <SceneBoundary>
            <Suspense fallback={null}><ArrivalScene scroll={scroll} registerWake={registerWake} present={present} /></Suspense>
          </SceneBoundary>
        </div>
        <header className="arrival-header">
          <div className="arrival-brand">
            <svg aria-hidden="true" width="44" height="36" viewBox="0 0 44 36" fill="none"
              stroke="currentColor" strokeWidth="1.65" strokeLinejoin="miter">
              <path d="M2 32 10 4l12 21L34 4l8 28M9 32l4-14 9 15 9-15 4 14" />
            </svg>
            MallVerse
          </div>
          <nav aria-label="Main">
            <button type="button" popoverTarget="arrival-menu">
              Menu
              <svg aria-hidden="true" width="25" height="16" viewBox="0 0 25 16" stroke="currentColor" strokeWidth="1.5">
                <path d="M0 4h25M0 12h25" />
              </svg>
            </button>
            <div id="arrival-menu" popover="auto">
              {experiences.filter(([id]) => id !== 'explore' && id !== 'catalogue')
                .map(([id, title]) => <a key={id} href={'#' + id}>{title}</a>)}
            </div>
          </nav>
        </header>
        <main className="arrival-copy">
          <div className="arrival-stage-grid">
            <div className="arrival-text-col">
              <div className="arrival-editorial">
                <div className="arrival-opening">
                  <p>The Art of Arrival</p>
                  <h1>A new dimension <br />of <em>shopping.</em></h1>
                </div>
                <section className="arrival-architecture">
                  <p>The Architecture</p>
                  <h2>A study in <em>curves.</em></h2>
                  <p className="arrival-description">Four storeys of glass catch the shifting sky. A sweep of bronze marks the entrance.</p>
                </section>
                <section className="arrival-atrium">
                  <p>The Grand Atrium</p>
                  <h2>Step into something <br /><em>extraordinary.</em></h2>
                  <p className="arrival-description">A world of discovery, designed around you.</p>
                </section>
                <section className="arrival-collection">
                  <p>The Collection</p>
                  <h2>Exceptional <br />by <em>design.</em></h2>
                  <p className="arrival-description">Discover the extraordinary in every detail.</p>
                </section>
                <section className="arrival-invitation">
                  <p>05 — The Invitation</p>
                  <h2>Beyond shopping.<br /><em>Beyond ordinary.</em></h2>
                  <p className="arrival-description">A world of discovery awaits.</p>
                </section>
              </div>
              <div className="arrival-actions">
                <a href="#explore">
                  Enter the Mall
                  <svg aria-hidden="true" width="23" height="18" viewBox="0 0 23 18" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <path d="M1 9h20m-7-7 7 7-7 7" />
                  </svg>
                </a>
                <a href="#catalogue">
                  <span>Shop Online</span>
                  <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4">
                    <path d="M2 12 12 2M2 2h10v10" />
                  </svg>
                </a>
              </div>
            </div>
            <Collection active={inCollection} />
          </div>
        </main>
        <button type="button" className="arrival-discover" aria-label="Discover the architecture"
          onClick={() => window.scrollTo({
            top: chapterLength.current, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
          })}>
          Discover
          <svg aria-hidden="true" width="14" height="24" viewBox="0 0 14 24" fill="none" stroke="currentColor">
            <path d="M7 1v21m-6-6 6 6 6-6" />
          </svg>
        </button>
      </div>
    </div>
  )
}
