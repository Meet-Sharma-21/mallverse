import { useState } from 'react'
import { guides, type Guide } from './guides'

function GuideLinks({ current }: { current?: Guide }) {
  return <nav className="guide-links" aria-label="Help topics">
    {guides.map(item => <a key={item.slug} href={'#help/' + item.slug}
      aria-current={item === current ? 'page' : undefined}>{item.title}</a>)}
  </nav>
}

export function Help({ guide, onShop }: { guide?: Guide; onShop: () => void }) {
  const [query, setQuery] = useState('')
  const words = query.trim().toLowerCase().split(/\s+/)
  const results = (guide ? [guide] : guides).map(({ title, questions }) => ({
    title, questions: questions.filter(pair => words.every(word => (title + ' ' + pair.join(' ')).toLowerCase().includes(word))),
  })).filter(group => group.questions.length)

  return <div className="service">
    <aside>
      {guide ? <a className="folio" href="#help">← Help Centre</a> : <span className="folio">MallVerse / Support</span>}
      <h1>{guide?.title ?? <>Help <em>Centre</em></>}</h1>
      <GuideLinks current={guide} />
      <a className="ink-link" href="#contact">Contact</a>
    </aside>
    <div>
      <label className="folio" htmlFor="faq-search">{guide ? 'Search this topic' : 'Search all questions'}</label>
      <input id="faq-search" type="search" placeholder={guide ? 'Enter a keyword' : 'Try “camera” or “zoom”'} value={query}
        onChange={event => setQuery(event.target.value)} />
      <div role="status">{!results.length && <p>No matching questions. Try a shorter search or clear the field.</p>}</div>
      {results.map(({ title, questions }) => <section key={title}>
        <h2>{guide ? 'Frequently asked questions' : title}</h2>
        {questions.map(([question, answer]) => <details key={question}>
          <summary>{question}</summary><p>{answer}</p>
        </details>)}
      </section>)}
      {guide && (guide.slug === 'visiting' ? <a href="#discover" className="ink-link">Explore the mall</a>
        : <a href="#catalogue" onClick={onShop} className="ink-link">Visit the boutique</a>)}
    </div>
  </div>
}

export function Contact() {
  const [note, setNote] = useState('')
  function download() {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([note], { type: 'text/plain;charset=utf-8' }))
    link.download = 'MallVerse-note.txt'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  return <div className="service">
    <aside>
      <span className="folio">MallVerse / Support</span>
      <h1>Contact</h1>
      <p>Help is available through our self-service guides. Email, live chat and direct enquiries are currently unavailable.</p>
      <GuideLinks />
      <a className="ink-link" href="#help">Search the Help Centre</a>
    </aside>
    <section>
      <h2>A note for yourself</h2>
      <p>Keep a question or a product reference for later. Download it as a text file before leaving this page. Nothing is sent to MallVerse.</p>
      <label className="folio" htmlFor="note">Your note</label>
      <textarea id="note" value={note} onChange={event => setNote(event.target.value)}
        placeholder="Leave out personal and payment details." rows={6} autoComplete="off" spellCheck={false} />
      <button type="button" onClick={download} disabled={!note.trim()}>Download note</button>
    </section>
  </div>
}
