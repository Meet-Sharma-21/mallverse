import type { Ref } from 'react'

export default function AtriumReveal({ waiting, ref }: { waiting: boolean; ref: Ref<HTMLDivElement> }) {
  return (
    <div className="atrium-reveal" ref={ref} role="status">
      <div className="atrium-location" aria-hidden={!waiting}>
        <span>Entering the</span>
        Grand Atrium
      </div>
    </div>
  )
}
