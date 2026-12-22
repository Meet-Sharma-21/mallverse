import { Component, lazy, Suspense, useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { HeaderControls } from '../SiteHeader'
import type { ProductDefinition } from '../products/types'
import { atriumPresentation, chapterAt, storyLength } from './arrivalPath'
import AtriumReveal from './AtriumReveal'
import './arrival.css'

const MallExperience = lazy(() => import('../world/mall/MallExperience'))
const motion = window.matchMedia('(prefers-reduced-motion: reduce)')

type Props = HeaderControls & {
  exploring: boolean
  discovering: boolean
  products: readonly ProductDefinition[]
}

export type ArrivalTrack = {
  read: () => number
  direct: boolean
  subscribe: (listener: () => void) => () => void
}

class SceneBoundary extends Component<{ children: ReactNode; onFailure: () => void }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch() { this.props.onFailure() }
  render() { return this.state.failed ? null : this.props.children }
}

export default function Arrival(props: Props) {
  // The hash changes in place on arrival. Only an explicit return home
  // starts a fresh visit, including when backing out of inspection.
  const [visit, setVisit] = useState(0)
  const previous = useRef(props.exploring)
  useLayoutEffect(() => {
    if (previous.current && !props.exploring) setVisit(value => value + 1)
    previous.current = props.exploring
  }, [props.exploring])
  return <Visit key={visit} {...props} />
}

function Visit({ exploring, discovering, products, settings, menuOpen }: Props) {
  const story = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLElement>(null)
  const reveal = useRef<HTMLDivElement>(null)
  const requested = useRef(exploring ? storyLength : 0)
  const wake = useRef<(() => void) | null>(null)
  const [track] = useState<ArrivalTrack>(() => ({
    direct: exploring,
    read: () => requested.current,
    subscribe(listener) {
      wake.current = listener
      return () => { wake.current = null }
    },
  }))
  const [prepare, setPrepare] = useState(exploring)
  const [playing, setPlaying] = useState(false)
  const [failed, setFailed] = useState(false)
  const [waiting, setWaiting] = useState(exploring)
  const fail = useCallback(() => setFailed(true), [])
  const present = useCallback((progress: number, blocked: boolean) => {
    const frame = stage.current
    if (!frame) return
    const chapter = chapterAt(progress)
    if (frame.dataset.chapter !== chapter) frame.dataset.chapter = chapter
    const layer = reveal.current
    if (layer && !motion.matches && !track.direct) {
      const { light, drift } = atriumPresentation(progress)
      if (light || layer.style.getPropertyValue('--light') !== '0') {
        layer.style.setProperty('--light', String(light))
        layer.style.setProperty('--drift', String(drift))
      }
    }
    setWaiting(blocked)
  }, [track])
  const enter = useCallback(() => {
    if (!stage.current || requested.current < storyLength) return
    setPlaying(true)
    if (!location.hash) location.hash = 'explore'
  }, [])

  useLayoutEffect(() => {
    const container = story.current
    const frame = stage.current
    if (!frame || !container) return
    const restoration = history.scrollRestoration
    history.scrollRestoration = 'manual'
    window.scrollTo({ top: 0, behavior: 'instant' })
    if (playing && !failed) return () => { history.scrollRestoration = restoration }
    // Following a forward history entry after going home must also
    // rejoin the mall. A fresh #explore visit is already in direct mode.
    if (exploring && !track.direct) window.scrollTo({ top: container.offsetHeight, behavior: 'instant' })
    let length = 1
    const update = () => {
      const progress = track.direct || window.scrollY >= length - 1
        ? storyLength : Math.max(0, window.scrollY / length * storyLength)
      requested.current = progress
      const started = progress > 0.055
      if (frame.hasAttribute('data-started') !== started) frame.toggleAttribute('data-started', started)
      if (progress > 0.08) setPrepare(true)
      if (failed || motion.matches || track.direct) {
        present(progress, !failed && progress === storyLength)
      }
      if (!wake.current && !failed && !motion.matches) setWaiting(progress > 0.08)
      wake.current?.()
    }
    const measure = () => {
      length = Math.max(1, container.offsetHeight - frame.offsetHeight)
      update()
    }
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    observer.observe(frame)
    measure()
    window.addEventListener('scroll', update, { passive: true })
    motion.addEventListener('change', update)
    return () => {
      history.scrollRestoration = restoration
      observer.disconnect()
      window.removeEventListener('scroll', update)
      motion.removeEventListener('change', update)
    }
  }, [exploring, failed, playing, present, track])

  // A stalled request may never reject. Offer recovery without ever
  // treating elapsed time as proof that the building is safe to enter.
  useLayoutEffect(() => {
    if (!waiting || failed || playing) return
    const timeout = window.setTimeout(fail, 60000)
    return () => window.clearTimeout(timeout)
  }, [fail, failed, playing, waiting])

  const interactive = playing && !failed
  return (
    <div className="arrival-story" ref={story} data-scroll={!interactive && !track.direct}
      style={{ '--story-length': storyLength } as CSSProperties}>
      <main className="arrival" ref={stage} data-playing={interactive} data-direct={track.direct}
        data-waiting={!interactive && waiting && !failed} data-failed={failed}>
        {!failed && <SceneBoundary onFailure={fail}>
          <Suspense fallback={null}>
            <MallExperience products={products} discovering={discovering} settings={settings} menuOpen={menuOpen} track={track} prepare={prepare}
              playing={playing} present={present} enter={enter} fail={fail} />
          </Suspense>
        </SceneBoundary>}
        <AtriumReveal ref={reveal} waiting={!interactive && waiting && !failed} />
        {!interactive && <>
          <h1 className="arrival-title">The art of <em>arrival.</em></h1>
          {!failed && !track.direct && <div className="arrival-cue">
            <span className="arrival-gesture" aria-hidden="true">
              <svg width="18" height="28" viewBox="0 0 18 28" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M9 3v21m-6-6 6 6 6-6" />
              </svg>
            </span>
            <span className="cue-scroll">Scroll to explore</span>
            <span className="cue-swipe">Swipe up to explore</span>
          </div>}
          {failed && <div className="arrival-error" role="alert">
            The 3D tour is unavailable. You can still shop online.
            <button type="button" onClick={() => location.reload()}>Try again</button>
          </div>}
        </>}
      </main>
    </div>
  )
}
