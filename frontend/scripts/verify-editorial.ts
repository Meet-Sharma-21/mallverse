import assert from 'node:assert/strict'
import test from 'node:test'
import { sitePage } from '../src/editorial/routes.ts'
import { stories } from '../src/editorial/stories.ts'

test('content routing leaves the home, mall and commerce destinations intact', () => {
  for (const hash of ['', '#', '#discover', '#explore', '#catalogue', '#product/phone', '#constructor', '#blogger']) {
    assert.equal(sitePage(hash), undefined)
  }
  assert.deepEqual(sitePage('#about'), { section: 'about', slug: '' })
  assert.deepEqual(sitePage('#help/access'), { section: 'help', slug: 'access' })
  assert.deepEqual(sitePage('#contact'), { section: 'contact', slug: '' })
  assert.deepEqual(sitePage('#blog/missing/path'), { section: 'blog', slug: 'missing/path' })
})

test('every Journal story has a distinct, shareable route', () => {
  const urls = stories.map(story => '#blog/' + story.slug)
  assert.equal(new Set(urls).size, stories.length)
  for (const url of urls) {
    const route = sitePage(new URL(url, 'https://example.test').hash)
    assert.equal(route?.section, 'blog')
    assert.ok(stories.some(story => story.slug === route?.slug))
  }
})
