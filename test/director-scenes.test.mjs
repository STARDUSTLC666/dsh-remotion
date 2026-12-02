import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { projectSources } from '../lib/media-templates.js'

const source = readFileSync(new URL('../templates/panels/video.js', import.meta.url), 'utf8')
const t = (_zh, en) => en
const fields = { template: 'title', title: 'Director fixture', body: 'First line\nSecond line', format: 'landscape', duration: 8 }
const image = id => ({ id, name: id + '.png', file: id + '.png', kind: 'image', bytes: 16 })
const project = (overrides = {}) => ({ ...fields, id: '00000000-0000-4000-8000-000000000001', revision: 1, updated: '2026-12-02T10:00:00.000Z', assets: [], renders: [], ...overrides })

function director() {
  let cursor = 0
  const states = [0, false, true, 'monitor', false]
  const context = {
    h: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(value => value !== null && value !== false && value !== undefined) }),
    W: { Button: 'Button', Input: 'Input', Status: 'Status', Icon: 'Icon' },
    useState(initial) { const index = cursor++; if (!(index in states)) states[index] = initial; return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value }] },
    useRef: () => ({ current: null }), useEffect() {},
    urlFor: (_project, action, params) => action + '/' + Object.values(params).join('/'),
  }
  runInNewContext(source + '\nthis.build = buildDirectorScenes; this.render = MediaDirectorConsole;', context)
  return { build: context.build, render(props) { cursor = 0; return context.render(props) }, states }
}
const plain = value => JSON.parse(JSON.stringify(value))
test('the stage monitor displays caption line breaks like the rendered composition', () => {
  assert.match(source, /\.media-stage-caption\s*\{[^}]*white-space:\s*pre-line\b/)
})
function nodes(tree) { return typeof tree === 'object' && tree !== null ? [tree, ...tree.children.flatMap(nodes)] : [] }
function text(tree) { return typeof tree === 'object' && tree !== null ? tree.children.map(text).join('') : String(tree) }

for (const template of ['title', 'product']) {
  test(template + ' director has one full-body scene matching the generated renderer', () => {
    const p = project({ template, assets: [image('a'), image('b')] }), model = director().build(p, p, t)
    assert.equal(model.scenes.length, 1)
    assert.deepEqual(plain(model.scenes.map(scene => [scene.start, scene.end, scene.caption, scene.imageAsset.id])), [[0, 8, 'First line\nSecond line', 'a']])
    for (const engine of ['hyperframes', 'remotion']) {
      const sources = projectSources(p, engine)
      if (engine === 'hyperframes') {
        assert.equal(Object.keys(sources).filter(path => /^compositions\/scene-\d+\.html$/.test(path)).length, 1)
        assert.ok(sources['compositions/scene-0.html'].includes('First line\nSecond line'))
      } else assert.equal(JSON.parse(sources['data.json']).body, model.scenes[0].caption)
    }
  })
}

test('slideshow scene count follows images and retains blank-line caption positions', () => {
  const p = project({ template: 'slideshow', duration: 9, body: 'First line\n\nThird line', assets: [image('a'), image('b'), image('c')] })
  const model = director().build(p, p, t)
  assert.deepEqual(plain(model.scenes.map(scene => [scene.start, scene.end, scene.caption, scene.imageAsset.id])), [[0, 3, 'First line', 'a'], [3, 6, '', 'b'], [6, 9, 'Third line', 'c']])
  const sources = projectSources(p, 'hyperframes')
  assert.ok(sources['compositions/scene-1.html'].includes('<p id="body-1"></p>'))
  assert.ok(sources['compositions/scene-2.html'].includes('Third line'))
})

test('two-image slideshow creates two scenes without repeating a lone caption', () => {
  const p = project({ template: 'slideshow', body: 'Only first scene', assets: [image('a'), image('b')] })
  assert.deepEqual(plain(director().build(p, p, t).scenes.map(scene => [scene.start, scene.end, scene.caption, scene.imageAsset.id])), [[0, 4, 'Only first scene', 'a'], [4, 8, '', 'b']])
})

test('empty and single-image slideshows retain a single full-body scene', () => {
  for (const assets of [[], [image('a')]]) {
    const p = project({ template: 'slideshow', assets }), model = director().build(p, p, t)
    assert.deepEqual(plain(model.scenes.map(scene => [scene.start, scene.end, scene.caption, scene.imageAsset?.id ?? null])), [[0, 8, 'First line\nSecond line', assets.length ? 'a' : null]])
  }
})

test('director monitor, timeline, script count and editing preserve the one-scene title contract', () => {
  const p = project(), env = director(), changes = [], dirty = []
  const tree = env.render({ engine: 'remotion', title: 'Remotion', project: p, fields: p, setFields: value => changes.push(value), setDirty: value => dirty.push(value), durationText: '8', durationValid: true, templates: [], lang: 'en', ready: true, controlId: 'fixture', t })
  const all = nodes(tree), find = name => all.find(node => node.props.className === name)
  assert.equal(text(find('media-stage-scene-tag')), 'SCENE 01 / 01')
  assert.equal(text(find('media-stage-caption')), 'First line\nSecond line')
  assert.equal(all.filter(node => node.props.className === 'media-clip-block').length, 1)
  assert.equal(all.filter(node => node.props.className === 'media-caption-pill').length, 1)
  assert.ok(all.some(node => node.type === 'Button' && text(node) === 'Script (1)'))
  const input = all.find(node => node.type === 'textarea')
  assert.doesNotMatch(input.props.placeholder, /one line per scene/i)
  input.props.onChange({ target: { value: 'Edited\nbody' } })
  assert.equal(changes[0].body, 'Edited\nbody'); assert.deepEqual(dirty, [true])
  all.find(node => node.props['aria-label'] === 'Next scene').props.onClick()
  assert.equal(env.states[0], 0)
})
