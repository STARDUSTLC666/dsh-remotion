import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const bundle = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const settle = () => new Promise(resolve => setImmediate(resolve))
const project = (id = 'a', revision = 1, fields = {}) => ({
  id, revision, title: 'Project ' + id, template: 'title', duration: 8, body: 'Original body',
  format: 'landscape', assets: [], renders: [], ...fields,
})
const list = (projects = [project()], jobs = []) => ({
  projects, jobs, templates: [{ id: 'title', zh: '标题卡', en: 'Title' }], environment: { ready: true },
})
const job = (state = 'running', projectId = 'a') => ({
  id: 'work-' + projectId, kind: 'preview', projectId, revision: 1, lines: [], state, stage: 'preview', url: 'http://localhost:1234/',
})

function find(node, predicate) {
  if (!node || typeof node !== 'object') return
  if (predicate(node)) return node
  for (const child of node.children || []) {
    const match = find(child, predicate)
    if (match) return match
  }
}
function button(tree, text) {
  const result = find(tree, item => item.children?.includes(text) && item.props.onClick)
  assert.ok(result, 'missing button: ' + text)
  return result.props
}
const field = (tree, key) => find(tree, item => item.props.id?.endsWith('-' + key))?.props
const change = (tree, key, value) => field(tree, key).onChange({ target: { value } })

// Render the real bundle but leave shared button/field primitives unexpanded.
// Each component owns its effects, hook slots and unmount cleanup.
async function fixture(t, initial = list(), locale) {
  let entry, view, slots = [], directorSlots = [], active, cursor, pending
  const calls = [], responses = new Map(), timers = new Map(), listeners = {}
  const respond = (action, value) => {
    if (!responses.has(action)) responses.set(action, [])
    responses.get(action).push(value)
  }
  const hold = action => {
    let release
    respond(action, new Promise(resolve => { release = resolve }))
    return release
  }
  respond('list', initial)
  const fetch = async (_, opts) => {
    const body = JSON.parse(opts.body)
    calls.push({ ...body, signal: opts.signal })
    const queued = responses.get(body.action)?.shift()
    const value = await (queued ?? (body.action === 'get' ? project(body.id) : body.action === 'list' ? initial : undefined))
    if (value?.status) return { ok: false, status: value.status, json: async () => ({ ok: false, ...value }) }
    assert.notEqual(value, undefined, 'unexpected ' + body.action)
    return { ok: true, json: async () => ({ ok: true, value }) }
  }
  function effect(fn, deps) {
    const store = active, key = cursor++, prev = store[key]
    if (prev && deps && deps.length === prev.deps?.length && deps.every((v, i) => Object.is(v, prev.deps[i]))) return
    pending.push(() => { prev?.cleanup?.(); store[key] = { deps, cleanup: fn() } })
  }
  const React = {
    Fragment: Symbol(), useId: () => 'fixture', useEffect: effect, useLayoutEffect: effect,
    cloneElement: (node, props) => ({ ...node, props: { ...node.props, ...props } }),
    useMemo: fn => fn(), useCallback: fn => fn, forwardRef: fn => fn,
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
    useState(value) {
      const store = active, i = cursor++
      if (!(i in store)) store[i] = typeof value === 'function' ? value() : value
      return [store[i], v => { store[i] = typeof v === 'function' ? v(store[i]) : v }]
    },
    useRef(value) { return active[cursor++] ??= { current: value } },
  }
  const window = {
    __ModuleLoader__: { load(module) { entry = module } },
    addEventListener(name, fn) { listeners[name] = fn }, removeEventListener(name) { delete listeners[name] },
  }
  const document = { baseURI: 'http://localhost/', visibilityState: 'visible' }
  runInNewContext(bundle, {
    window, document, fetch, URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
    setInterval(fn, ms) { timers.set(ms, fn); return ms }, clearInterval(ms) { timers.delete(ms) },
  })
  entry.factory(name => { if (name === 'react') return React; throw Error(name) }).apply({
    slots: { inject(_, fn) { fn() }, register(meta, component) { if (meta.name === 'main') view = component; return () => {} } },
  })
  function draw(component, args, store) {
    active = store; cursor = 0; pending = []
    const tree = component(args)
    pending.forEach(fn => fn())
    return tree
  }
  function render() {
    const tree = draw(view, { locale }, slots)
    return { ...tree, children: [tree.props.actions, ...tree.children] }
  }
  function director() {
    const item = find(render(), n => n.type?.name === 'MediaDirectorConsole')
    return draw(item.type, item.props, directorSlots)
  }
  function close() {
    for (const slot of [...slots, ...directorSlots]) slot?.cleanup?.()
    slots = []; directorSlots = []
  }
  async function open(index = 0) {
    const library = find(render(), n => n.type?.name === 'ProjectLibrary').props
    library.renderItem(library.items[index]).props.onClick()
    await settle()
  }
  function form() {
    const tree = render()
    find(tree, n => n.props['data-director-mode'] === 'form').props.onClick()
    return render()
  }
  t.after(close)
  render()
  await settle()
  return { render, director, form, open, close, respond, hold, calls, timers, listeners }
}

test('the environment panel and prepare steps match the packaged renderer', async t => {
  const hyperframes = pkg.name === 'dsh-hyperframes'
  const prepare = { id: 'setup', state: 'running', kind: 'prepare', stageCode: 'verify-cli', lines: [] }
  const initial = { ...list([], [prepare]), environment: { ready: false, installed: hyperframes } }
  const f = await fixture(t, initial, { getSnapshot: () => ({ active: 'en' }) })
  f.render().props.tabs.onChange('environment')
  const page = f.render()
  const progress = find(page, n => n.props.role === 'progressbar').props
  assert.equal(progress['aria-valuenow'], hyperframes ? 4 : 3)
  assert.equal(progress['aria-valuemax'], hyperframes ? 6 : 4)
  const panel = find(page, n => n.type?.name === 'MediaEnvironment')
  const tree = panel.type(panel.props)
  const hint = find(tree, n => n.props.className === 'muted').children[0]
  const license = find(tree, n => n.props.href === 'https://www.remotion.dev/license')
  if (hyperframes) {
    assert.match(hint, /installed official CLI and GSAP/)
    assert.match(hint, /HYPERFRAMES_BROWSER_PATH/)
    assert.equal(license, undefined)
    f.respond('list', { ...initial, environment: { ready: false, installed: false } })
    f.listeners.focus()
    await settle()
    const fresh = find(f.render(), n => n.props.role === 'progressbar').props
    assert.equal(fresh['aria-valuenow'], 5)
    assert.equal(fresh['aria-valuemax'], 7)
  } else {
    assert.match(hint, /REMOTION_BROWSER_EXECUTABLE/)
    assert.doesNotMatch(hint, /GSAP|HYPERFRAMES|FFprobe/)
    assert.ok(license)
  }
})

test('editable downloads target this engine and the opened revision', async t => {
  const f = await fixture(t)
  f.respond('get', project('a', 7))
  await f.open()
  f.render().props.tabs.onChange('exports')
  const panel = find(f.render(), n => n.type?.name === 'MediaExports')
  const link = find(panel.type(panel.props), n => n.props.href?.includes('kind=source'))
  const url = new URL(link.props.href)
  assert.equal(url.pathname, '/api/' + pkg.name + '/workbench')
  assert.equal(url.searchParams.get('id'), 'a')
  assert.equal(url.searchParams.get('revision'), '7')
})

test('simultaneous title, body and duration edits survive switching between director and form', async t => {
  const f = await fixture(t)
  await f.open()
  const d = f.director()
  change(d, 'title', 'New title')
  find(d, n => n.type === 'textarea').props.onChange({ target: { value: 'New body' } })
  change(d, 'duration', '17')
  const form = f.form()
  assert.equal(field(form, 'title').value, 'New title')
  assert.equal(field(form, 'body').value, 'New body')
  assert.equal(field(form, 'duration').value, '17')
  change(form, 'title', 'Second')
  change(form, 'format', 'portrait')
  assert.equal(field(f.render(), 'title').value, 'Second')
})

test('returning to the editor preserves an intentionally empty duration and disables saving', async t => {
  const f = await fixture(t)
  await f.open()
  change(f.form(), 'duration', '')
  f.render()
  f.close()
  f.render()
  await settle()
  const form = f.form()
  assert.equal(field(form, 'duration').value, '')
  assert.equal(button(form, '保存工程').disabled, true)
})

test('an older library response cannot roll back a newly opened project or replace its task', async t => {
  const f = await fixture(t)
  const finish = f.hold('list')
  f.listeners.focus()
  const request = f.calls.at(-1)
  f.respond('get', project('a', 3, { title: 'New revision' }))
  await f.open()
  f.render()
  finish(list([project()], [job()]))
  await settle()
  assert.equal(field(f.form(), 'title').value, 'New revision')
  assert.equal(request.signal.aborted, true)
  assert.equal(f.timers.has(1000), false)
})

test('failed list refresh after save and continue does not leave a dirty library or duplicate writes', async t => {
  const f = await fixture(t)
  await f.open()
  change(f.form(), 'title', 'Changed')
  button(f.render(), '返回项目').onClick()
  f.respond('update', project('a', 2, { title: 'Changed' }))
  f.respond('list', { status: 503, message: 'Offline' })
  await button(f.render(), '保存后继续').onClick()
  const tree = f.render()
  assert.ok(button(tree, '新建视频'))
  assert.ok(button(tree, '刷新工程和任务'))
  assert.equal(f.calls.filter(c => c.action === 'update').length, 1)
  assert.doesNotThrow(() => f.listeners.beforeunload({ preventDefault: () => assert.fail('dirty') }))
})

test('merge against a newer revision retains local edits and remote changes without an automatic write', async t => {
  const f = await fixture(t)
  await f.open()
  change(f.form(), 'title', 'Local')
  f.respond('update', { status: 409, code: 'CONFLICT', message: 'Conflict' })
  await button(f.render(), '保存工程').onClick()
  f.respond('get', project('a', 2, { body: 'Remote' }))
  await button(f.render(), '比较并保留我的修改').onClick()
  const tree = f.render()
  assert.equal(field(tree, 'body').value, 'Remote')
  assert.equal(field(tree, 'title').value, 'Local')
  assert.equal(f.calls.filter(c => c.action === 'update').length, 1)
  f.respond('update', project('a', 3, { title: 'Local', body: 'Remote' }))
  await button(tree, '保存工程').onClick()
  assert.equal(f.calls.at(-1).revision, 2)
})

test('overlapping edits need explicit review and cancelling never overwrites either side', async t => {
  const f = await fixture(t)
  await f.open()
  change(f.form(), 'title', 'Mine')
  f.respond('update', { status: 409, code: 'CONFLICT', message: 'Conflict' })
  await button(f.render(), '保存工程').onClick()
  f.respond('get', project('a', 2, { title: 'Theirs' }))
  await button(f.render(), '比较并保留我的修改').onClick()
  const tree = f.render()
  assert.ok(find(tree, n => n.children?.includes('最新版：Theirs')))
  button(tree, '取消').onClick()
  assert.equal(field(f.render(), 'title').value, 'Mine')
  assert.equal(button(f.render(), '保存工程').disabled, true)
  assert.equal(f.calls.filter(c => c.action === 'update').length, 1)
})

test('active job for a different project never binds its Studio preview to this editor', async t => {
  const f = await fixture(t, list([project(), project('b')], [job('running', 'b')]))
  assert.equal(button(f.render(), '新建视频').disabled, false)
  await f.open()
  const d = f.director()
  assert.equal(field(d, 'title').disabled, false)
  assert.equal(find(d, n => n.props.href === job().url), undefined)
  assert.equal(button(d, '启动 Studio 预览').disabled, true)
})

test('terminal task unlocks the editor even if its follow-up list call fails', async t => {
  const f = await fixture(t)
  await f.open()
  f.respond('preview', job())
  await button(f.director(), '启动 Studio 预览').onClick()
  f.render()
  f.respond('job', job('done'))
  f.respond('list', { status: 503, message: 'Offline' })
  await f.timers.get(1000)()
  await settle()
  assert.equal(field(f.form(), 'title').disabled, false)
  assert.ok(button(f.render(), '刷新工程和任务'))
  assert.equal(f.timers.has(1000), false)
})

test('director scrubbing owns one pointer and keeps its final position across fast pointer events', async t => {
  const f = await fixture(t)
  await f.open()
  const track = find(f.director(), n => n.props.role === 'slider').props
  track.ref.current = { getBoundingClientRect: () => ({ left: 0, width: 80 }) }
  const pointer = { pointerId: 1, currentTarget: {}, clientX: 10 }
  track.onPointerDown(pointer)
  track.onPointerMove({ ...pointer, pointerId: 2, clientX: 80 })
  track.onPointerUp({ ...pointer, type: 'pointerup', clientX: 50 })
  assert.equal(find(f.director(), n => n.props.role === 'slider').props['aria-valuenow'], 5)
})

test('a deleted project can be recovered as an unsaved text draft without claiming to copy its assets', async t => {
  const f = await fixture(t)
  await f.open()
  change(f.form(), 'title', 'Keep this title')
  f.respond('update', { status: 404, code: 'PROJECT_NOT_FOUND', message: 'Gone' })
  await button(f.render(), '保存工程').onClick()
  button(f.render(), '保留文字和设置为新草稿（不含素材）').onClick()
  const draft = f.render()
  assert.equal(field(draft, 'title').value, 'Keep this title')
  assert.equal(f.calls.some(c => c.action === 'create'), false)
  f.respond('create', project('new'))
  await button(draft, '保存工程').onClick()
  assert.equal(f.calls.at(-1).action, 'create')
  assert.equal(f.calls.at(-1).fields.title, 'Keep this title')
})

test('job conflicts are not mistaken for revision conflicts', async t => {
  const f = await fixture(t)
  await f.open()
  f.respond('preview', { status: 409, code: 'JOB_CONFLICT', message: 'Already running' })
  await button(f.director(), '启动 Studio 预览').onClick()
  const tree = f.render()
  assert.ok(find(tree, n => n.children?.includes('Already running')))
  assert.ok(button(tree, '刷新工程和任务'))
})

test('closing the view cancels a pending job check and a late reply cannot trigger a list reload', async t => {
  const f = await fixture(t, list([project()], [job()]))
  f.render()
  const finish = f.hold('job')
  const poll = f.timers.get(1000)()
  const last = f.calls.at(-1)
  f.close()
  finish(job('done'))
  await poll
  assert.equal(f.calls.at(-1), last)
  assert.equal(last.signal?.aborted, true)
  assert.equal(f.timers.size, 0)
})

test('an immediate library refresh after Back does not reopen the project', async t => {
  const f = await fixture(t)
  await f.open()
  button(f.render(), '返回项目').onClick()
  await settle()
  assert.ok(button(f.render(), '新建视频'))
})
