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

test('monitor and export agree about page count, aspect ratio, text fit and unavailable actions', async () => {
  const { mediaLayout, MEDIA_FORMATS } = await import('../lib/media-templates.js')
  for (const engine of ['remotion', 'hyperframes']) {
    for (const format of Object.keys(MEDIA_FORMATS)) {
      const assets = [image('a'), image('b')]
      const p = project({ format, template: 'slideshow', assets, duration: 4 })
      const layout = mediaLayout(p, assets.length, MEDIA_FORMATS[format])
      assert.equal(layout.problem, '')
      assert.equal(layout.count, director().build(p, p, t).scenes.length)
      const output = projectSources(p, engine)
      assert.ok(Object.keys(output).length > 3)
      for (const [changes, expected] of [[{duration: 3}, 'SLIDESHOW_DURATION'], [{body:'A\nB\nC'}, 'SLIDESHOW_LINES'], [{body:'test\n'.repeat(60),template:'title'},'TEXT_OVERFLOW']]) {
        const bad = { ...p, ...changes }
        assert.equal(mediaLayout(bad, assets.length, MEDIA_FORMATS[format]).problem, expected)
        assert.throws(() => projectSources(bad, engine), { code: expected })
        const tree = director().render({ fields: bad, project: bad, layout, durationValid: true, templates: [], lang: 'en', ready: true, slideshowWarning: expected, t })
        const blocked = nodes(tree).filter(item => ['Start Studio preview','Export MP4'].includes(text(item)) && item.type === 'Button')
        assert.equal(blocked.length, 2)
        assert.ok(blocked.every(item => item.props.disabled))
      }
    }
  }
})

test('template selection does not write a project and active tools do not mark the edit dirty', () => {
  const library = readFileSync(new URL('../templates/panels/library.js', import.meta.url), 'utf8')
  const env = director(), picked = [], dirty = []
  const render = runInNewContext(library + '\nMediaStart', {
    h: (type, props, ...children) => ({type, props: props || {}, children: children.flat(Infinity)})
  })
  const templates = ['title','product','slideshow'].map(id => ({id, en:id}))
  const tree = render({engine:'remotion',templates,t,lang:'en',onSelect:id=>picked.push(id)})
  for (const b of nodes(tree).filter(n => n.props['data-template-start'])) b.props.onClick()
  assert.deepEqual(picked, templates.map(t=>t.id))
  const p=project(), model=env.render({fields:p,project:p,engine:'remotion',templates,lang:'en',durationValid:true,ready:true,t,setDirty:v=>dirty.push(v)})
  const keys=nodes(model).filter(n=>['media-tpl-pill','media-mech-key'].includes(n.props.className) && n.props['aria-pressed'])
  assert.equal(keys.length,2)
  keys.forEach(k=>k.props.onClick())
  assert.deepEqual(dirty,[])
  assert.doesNotMatch(text(model),/120 BPM/)
})

test('timeline keyboard commands reach both ends and pause the layout preview', () => {
  const p = project({ template: 'slideshow', assets: [image('a'), image('b')] })
  const env = director()
  const draw = () => nodes(env.render({ fields: p, project: p, templates: [], t, durationValid:true }))
  let count = 0
  for (const [key, expected, label] of [['End',8,'Second line'], ['ArrowDown',7.5,'Second line'], ['Home',0,'First line'], ['ArrowUp',0.5,'First line']]) {
    env.states[1] = true
    draw().find(n => n.props.role === 'slider').props.onKeyDown({ key, preventDefault(){count++} })
    assert.equal(env.states[0], expected)
    assert.equal(env.states[1], false)
    assert.ok(draw().find(n => n.props.role === 'slider').props['aria-valuetext'].includes(label))
  }
  assert.equal(count, 4)
})
