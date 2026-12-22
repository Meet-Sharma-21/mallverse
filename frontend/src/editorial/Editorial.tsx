import { useLayoutEffect, useRef } from 'react'
import atrium from '../home/arrival-atrium.webp'
import outside from '../home/arrival-wide.webp'
import headphones from '../home/collection-headphones.webp'
import phone from '../home/collection-smartphone.webp'
import laptop from '../home/collection-laptop.webp'
import { pages, type SitePage } from './routes'
import { stories, type Story } from './stories'
import { guides } from './guides'
import { Contact, Help } from './Support'
import './editorial.css'

const images = { atrium, headphones, phone, laptop }
type ShopProps = { onShop: () => void }

function Journal() {
  const [lead, ...more] = stories
  return <>
    <div className="journal-heading">
      <h1>The <em>Journal</em></h1>
      <span className="folio">MallVerse Editorial</span>
    </div>
    <a className="cover" href={'#blog/' + lead.slug}>
      <img src={images[lead.image]} alt="" fetchPriority="high" />
      <div>
        <span className="folio">Featured &nbsp; / &nbsp; {lead.topic}</span>
        <h2>{lead.title}</h2>
        <p>{lead.description}</p>
        <span className="ink-link">Read story</span>
      </div>
    </a>
    <section className="story-index" aria-label="More stories">
      {more.map(story => <a key={story.slug} href={'#blog/' + story.slug}>
        <div><img loading="lazy" src={images[story.image]} alt="" /></div>
        <span className="folio">{story.topic}</span>
        <h2>{story.title}</h2>
        <p>{story.description}</p>
      </a>)}
    </section>
  </>
}

function Article({ story, onShop }: ShopProps & { story: Story }) {
  const next = stories[(stories.indexOf(story) + 1) % stories.length]
  return <article>
    <header className="story-intro">
      <div>
        <a href="#blog" className="folio">← The Journal</a>
        <span className="folio">{story.topic}</span>
        <h1>{story.title}</h1>
        <p>{story.description}</p>
      </div>
      <img src={images[story.image]} alt="" />
    </header>
    <div className="reading">
      {story.sections.map(([heading, text]) => <section key={heading}>
        <h2>{heading}</h2>
        <p>{text}</p>
      </section>)}
      <a className="ink-link" href={story.href} onClick={story.href === '#catalogue' ? onShop : undefined}>{story.action}</a>
    </div>
    <a className="next-story" href={'#blog/' + next.slug}>
      <span className="folio">Read next &nbsp; / &nbsp; {next.topic}</span>
      <span>{next.title} ↗</span>
    </a>
  </article>
}

function About({ onShop }: ShopProps) {
  return <>
    <div className="cover">
      <img src={outside} alt="The glass façade at the entrance to MallVerse" />
      <div>
        <span className="folio">About MallVerse</span>
        <h1>Room to <em>roam.</em></h1>
      </div>
    </div>
    <div className="brand-story">
      <h2>We built MallVerse for the pleasure of <em>looking around.</em></h2>
      <div>
        <p>There’s a moment on a good shopping trip when you forget the errand that brought you in. A glimpse through a window catches your eye and you take the long way back.</p>
        <p>We want to bring that freedom to shopping online. In MallVerse, the distance between the front doors and a shop is yours to explore. Step into the Grand Atrium, change your point of view or take a guided look across the floors.</p>
        <a className="ink-link" href="#discover">Explore the mall</a>
      </div>
    </div>
    <section className="story-intro">
      <div>
        <span className="folio">The Digital Boutique</span>
        <h2>From a storefront to a <em>single detail.</em></h2>
        <p>Already know what you’re looking for? Go straight to the collection. Compare studio views or turn a model in your hands. The boutique is open for browsing and product inspection. Ordering is unavailable.</p>
        <a className="ink-link" href="#catalogue" onClick={onShop}>Visit the boutique</a>
      </div>
      <img src={headphones} loading="lazy" alt="Studio view of the over-ear headphones" />
    </section>
  </>
}

export default function Editorial({ page, onShop }: ShopProps & { page: SitePage }) {
  const { section, slug } = page
  const story = section === 'blog' ? stories.find(item => item.slug === slug) : undefined
  const guide = section === 'help' ? guides.find(item => item.slug === slug) : undefined
  const missing = slug && !story && !guide
  const title = missing ? 'Page unavailable' : story?.title ?? guide?.title ?? pages[section]
  const main = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const previous = document.title
    document.title = title + ' · MallVerse'
    window.scrollTo({ top: 0, behavior: 'instant' })
    main.current?.focus({ preventScroll: true })
    return () => { document.title = previous }
  }, [title])

  return <main className="editorial" id={slug ? section + '/' + slug : section} ref={main} tabIndex={-1}>
    {missing ? <div className="reading"><h1>{title}</h1><a className="ink-link" href={'#' + section}>{pages[section]}</a></div>
      : story ? <Article story={story} onShop={onShop} />
      : section === 'blog' ? <Journal />
      : section === 'about' ? <About onShop={onShop} />
      : section === 'help' ? <Help guide={guide} onShop={onShop} />
      : <Contact />}
  </main>
}
