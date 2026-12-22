export const pages = {
  blog: 'The Journal',
  about: 'About MallVerse',
  help: 'Help Centre',
  contact: 'Contact',
} as const

export type SitePage = { section: keyof typeof pages; slug: string }

export function sitePage(hash: string): SitePage | undefined {
  const [section, ...rest] = hash.slice(1).split('/')
  if (!Object.hasOwn(pages, section)) return
  return { section: section as keyof typeof pages, slug: rest.join('/') }
}
