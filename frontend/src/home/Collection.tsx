import headphonesStill from './collection-headphones.webp'
import laptopStill from './collection-laptop.webp'
import smartwatchStill from './collection-smartwatch.webp'
import './collection.css'

type EditorialPiece = Readonly<{
  id: 'ELEC-HP-001' | 'ELEC-SW-001' | 'ELEC-LP-001'
  slot: 'lead' | 'upper' | 'lower'
  name: string
  discipline: string
  price: string
  store: string
  image: string
  alt: string
}>

// Verified live NexTech demonstration entries and CC0-derived studio renders.
const featuredPieces: readonly EditorialPiece[] = [
  {
    id: 'ELEC-HP-001',
    slot: 'lead',
    name: 'White Wireless Headphones',
    discipline: 'Audio · Electronics',
    price: '₹2,499',
    store: 'NexTech · G',
    image: headphonesStill,
    alt: 'White Wireless Headphones studio render from the approved 3D model',
  },
  {
    id: 'ELEC-SW-001',
    slot: 'upper',
    name: 'Smartwatch',
    discipline: 'Wearable Timepiece',
    price: '₹4,999',
    store: 'NexTech · G',
    image: smartwatchStill,
    alt: 'Smartwatch studio render showing the dark glass face and metallic case',
  },
  {
    id: 'ELEC-LP-001',
    slot: 'lower',
    name: 'Laptop',
    discipline: 'Computing · Electronics',
    price: '₹59,999',
    store: 'NexTech · G',
    image: laptopStill,
    alt: 'Silver Laptop studio render angled to highlight the minimalist chassis',
  },
]

export default function Collection({ active }: { active: boolean }) {
  const tabIndex = active ? undefined : -1

  return (
    <aside className="collection-showcase" aria-label="Featured collection" aria-hidden={!active}>
      <div className="collection-composition">
        {featuredPieces.map(piece => (
          <a
            key={piece.id}
            href={`#product/${piece.id}`}
            className={`collection-plate collection-plate--${piece.slot}`}
            tabIndex={tabIndex}
            aria-label={`Inspect ${piece.name} in 3D, ${piece.price}, ${piece.store}`}
          >
            <div className="collection-frame">
              <img src={piece.image} alt={piece.alt} width={987} height={987} loading="lazy" decoding="async" />
            </div>
            <div className="collection-meta">
              <span className="collection-discipline">{piece.discipline}</span>
              <span className="collection-name">{piece.name}</span>
              <span className="collection-detail">
                <span>{piece.price}</span>
                <span aria-hidden="true">·</span>
                <span>{piece.store}</span>
              </span>
            </div>
          </a>
        ))}
      </div>
      <div className="collection-footnote">
        <span>Luxury watch, fashion &amp; footwear maisons planned across Levels G–L2.</span>
        <a href="#catalogue" tabIndex={tabIndex}>
          Full catalogue
          <svg aria-hidden="true" width="16" height="12" viewBox="0 0 16 12" fill="none" stroke="currentColor" strokeWidth="1.4">
            <path d="M1 6h13M9.5 1.5 14 6l-4.5 4.5" />
          </svg>
        </a>
      </div>
    </aside>
  )
}
