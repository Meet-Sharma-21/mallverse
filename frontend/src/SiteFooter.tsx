import { Monogram } from './SiteHeader'

const year = new Date().getFullYear()

export function SiteFooter({ onShop }: { onShop: () => void }) {
  return <footer className="site-footer">
    <a className="site-wordmark" href="#" aria-label="MallVerse home">
      <Monogram /><span>MallVerse</span>
    </a>
    <nav aria-label="Visit">
      <strong>Visit</strong>
      <a href="#discover">Explore the mall</a>
      <a href="#catalogue" onClick={onShop}>Digital Boutique</a>
    </nav>
    <nav aria-label="Stories">
      <strong>MallVerse</strong>
      <a href="#about">About us</a>
      <a href="#blog">The Journal</a>
    </nav>
    <nav aria-label="Support">
      <strong>Support</strong>
      <a href="#help">Help Centre</a>
      <a href="#contact">Contact</a>
    </nav>
    <div><small>© {year} MallVerse</small>
      <a href="#help/access">Accessibility &amp; display</a>
    </div>
  </footer>
}
