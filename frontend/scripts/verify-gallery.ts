import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'

test('each registered standard product has three distinct gallery renders and its original studio image', () => {
  const dir = new URL('../src/commerce/gallery/', import.meta.url)
  const register = readFileSync(new URL('../../docs/asset-licenses.md', import.meta.url), 'utf8')
  const ids = Array.from(register.matchAll(/^- Asset ID: (ELEC-[-A-Z0-9]+)$/gm), match => match[1])
  assert.equal(ids.length, 8)
  const expected = ids.flatMap(id => ['face', 'turn', 'reverse'].map(angle => `${id}-${angle}.webp`))
  assert.deepEqual(readdirSync(dir).sort(), expected.sort())
  for (const id of ids) {
    const images = expected.filter(path => path.startsWith(id + '-')).map(path => readFileSync(new URL(path, dir)))
    for (const [i, image] of images.entries()) {
      assert.equal(image.toString('ascii', 8, 12), 'WEBP')
      assert.ok(image.length > 6000)
      assert.ok(images.slice(0, i).every(previous => !previous.equals(image)), id + ' repeated angle')
    }
  }
  const home = new URL('../src/home/', import.meta.url)
  assert.equal(readdirSync(home).filter(name => /^collection-.*\.webp$/.test(name)).length, ids.length)
})
