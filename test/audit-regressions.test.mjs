import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MediaStore } from '../lib/media-store.js'
import { MediaWorkbench, installMediaWorkbench } from '../lib/media-workbench.js'

const testRoot = dirname(fileURLToPath(import.meta.url))
const fields = { template: 'title', title: 'Audit fixture', body: 'Preserve this project.', format: 'landscape', duration: 8 }
const healthyIds = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002']
const corruptId = '00000000-0000-4000-8000-000000000003'
const assetId = '00000000-0000-4000-8000-000000000004'
const renderId = '00000000-0000-4000-8000-000000000005'
const record = (id, updated = '2026-12-02T10:00:00.000Z') => ({ ...fields, id, revision: 1, updated, assets: [], renders: [] })

async function fixture(t) {
  const root = await mkdtemp(join(testRoot, '.audit-fixture-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return new MediaStore('remotion', root)
}
async function persist(store, project, id = project.id) {
  const dir = join(store.root, 'projects', id)
  await mkdir(dir, { recursive: true })
  const bytes = JSON.stringify(project, null, 2)
  const path = join(dir, 'project.json')
  await writeFile(path, bytes)
  return { path, bytes }
}

for (const [label, updated] of [['missing', undefined], ['number', 12], ['null', null], ['object', {}], ['empty', ''], ['invalid date', 'not-a-date']]) {
  test('corrupt ' + label + ' updated metadata is isolated without changing persisted bytes or blocking create', async t => {
    const store = await fixture(t)
    await persist(store, record(healthyIds[0], '2026-12-02T09:00:00.000Z'))
    await persist(store, record(healthyIds[1], '2026-12-02T11:00:00.000Z'))
    const damaged = await persist(store, { ...record(corruptId), updated })
    await assert.rejects(store.get(corruptId), error => error.code === 'PROJECT_CORRUPT')
    const result = await store.listWithWarnings()
    assert.deepEqual(result.projects.map(project => project.id), [healthyIds[1], healthyIds[0]])
    assert.deepEqual(result.corrupted.map(project => project.id), [corruptId])
    const created = await store.create(fields)
    assert.equal(created.title, fields.title)
    assert.equal((await store.list()).length, 3)
    assert.equal(await readFile(damaged.path, 'utf8'), damaged.bytes)
  })
}

test('valid timestamp offsets retain chronological order', async t => {
  const store = await fixture(t)
  await persist(store, record(healthyIds[0], '2026-12-02T12:00:00.000+08:00'))
  await persist(store, record(healthyIds[1], '2026-12-02T05:00:00.000Z'))
  assert.deepEqual((await store.list()).map(project => project.id), [healthyIds[1], healthyIds[0]])
})

for (const [label, change] of [
  ['null asset', { assets: [null] }],
  ['invalid asset kind', { assets: [{ id: assetId, name: 'image.png', file: assetId + '.png', kind: 'unknown', bytes: 10 }] }],
  ['invalid asset size', { assets: [{ id: assetId, name: 'image.png', file: assetId + '.png', kind: 'image', bytes: -1 }] }],
  ['null render', { renders: [null] }],
  ['invalid render timestamp', { renders: [{ id: renderId, revision: 1, bytes: 12, created: 'invalid-date' }] }],
  ['invalid render revision', { renders: [{ id: renderId, revision: 0, bytes: 12, created: '2026-12-02T10:00:00.000Z' }] }],
]) {
  test('malformed persisted ' + label + ' is reported as project corruption', async t => {
    const store = await fixture(t), damaged = await persist(store, { ...record(corruptId), ...change })
    await assert.rejects(store.get(corruptId), error => error.code === 'PROJECT_CORRUPT')
    assert.deepEqual((await store.listWithWarnings()).corrupted.map(project => project.id), [corruptId])
    assert.equal(await readFile(damaged.path, 'utf8'), damaged.bytes)
  })
}

function registrationFixture(t, { toolFailure, routeFailure, throwing = [], effectFailure, deferred = false } = {}) {
  const tools = new Set(), routes = new Set(), calls = new Map(), effects = [], hostEffects = [], listeners = [], disposed = []
  const original = MediaWorkbench.prototype.dispose
  t.mock.method(MediaWorkbench.prototype, 'dispose', function (...args) { disposed.push(this); return Reflect.apply(original, this, args) })
  const release = (set, name) => () => {
    calls.set(name, (calls.get(name) || 0) + 1)
    set.delete(name)
    if (throwing.includes(name)) throw new Error('fixture disposer: ' + name)
  }
  const host = {
    connection: { fetch: { register(route) {
      const key = 'route-' + (route.path.split('/').at(-1) === 'workbench' ? 'main' : route.path.split('/').at(-1))
      if (routeFailure?.key === key) throw routeFailure.error
      routes.add(key); return release(routes, key)
    } } },
    effect(factory) { hostEffects.push(factory()) },
  }
  let injection
  const ctx = {
    tools: { register(tool) {
      if (toolFailure?.name === tool.name) throw toolFailure.error
      tools.add(tool.name); return release(tools, tool.name)
    } },
    inject(_dependencies, callback) { injection = callback; if (!deferred) callback(host) },
    effect(factory) { if (effectFailure) throw effectFailure; effects.push(factory()) },
    on(event, callback) { if (event === 'dispose') listeners.push(callback) },
  }
  return { ctx, tools, routes, calls, effects, hostEffects, listeners, disposed, inject: () => injection(host) }
}

test('a throwing tool disposer releases remaining tools, routes and workbench exactly once', t => {
  const f = registrationFixture(t, { throwing: ['remotion_render'] })
  const workbench = installMediaWorkbench(f.ctx, 'remotion')
  for (const cleanup of [...f.effects, ...f.listeners, ...f.hostEffects]) { assert.doesNotThrow(cleanup); assert.doesNotThrow(cleanup) }
  assert.equal(f.tools.size, 0); assert.equal(f.routes.size, 0)
  assert.deepEqual(Object.fromEntries(f.calls), { remotion_render: 1, remotion_project: 1, 'route-upload': 1, 'route-actions': 1, 'route-main': 1 })
  assert.deepEqual(f.disposed, [workbench])
})

test('second tool registration failure rolls back acquired resources and preserves the original error', t => {
  const error = new Error('fixture render registration')
  const f = registrationFixture(t, { toolFailure: { name: 'remotion_render', error }, throwing: ['remotion_project'] })
  assert.throws(() => installMediaWorkbench(f.ctx, 'remotion'), actual => actual === error)
  assert.equal(f.tools.size, 0); assert.equal(f.routes.size, 0); assert.equal(f.disposed.length, 1)
  assert.equal(f.calls.get('remotion_project'), 1); assert.equal(f.calls.get('route-main'), 1); assert.equal(f.calls.get('route-upload'), 1)
})

test('upload registration failure releases both earlier routes even when rollback throws', t => {
  const error = new Error('fixture upload registration')
  const f = registrationFixture(t, { routeFailure: { key: 'route-upload', error }, throwing: ['route-main'] })
  assert.throws(() => installMediaWorkbench(f.ctx, 'remotion'), actual => actual === error)
  assert.equal(f.routes.size, 0); assert.equal(f.tools.size, 0); assert.equal(f.disposed.length, 1)
  assert.equal(f.calls.get('route-main'), 1)
  assert.equal(f.calls.get('route-actions'), 1)
})

test('route service cleanup isolates throwing disposers and stays idempotent during later plugin disposal', t => {
  const f = registrationFixture(t, { throwing: ['route-upload'] })
  installMediaWorkbench(f.ctx, 'remotion')
  for (const cleanup of [...f.hostEffects, ...f.hostEffects, ...f.listeners]) assert.doesNotThrow(cleanup)
  assert.equal(f.routes.size, 0); assert.equal(f.tools.size, 0)
  assert.equal(f.calls.get('route-main'), 1); assert.equal(f.calls.get('route-upload'), 1); assert.equal(f.disposed.length, 1)
})

test('cleanup-hook registration failure rolls back tools and routes without masking the failure', t => {
  const error = new Error('fixture lifecycle registration')
  const f = registrationFixture(t, { effectFailure: error, throwing: ['remotion_render', 'route-upload'] })
  assert.throws(() => installMediaWorkbench(f.ctx, 'remotion'), actual => actual === error)
  assert.equal(f.tools.size, 0); assert.equal(f.routes.size, 0); assert.equal(f.disposed.length, 1)
})

test('late connection injection cannot register routes after plugin teardown', t => {
  const f = registrationFixture(t, { deferred: true })
  installMediaWorkbench(f.ctx, 'remotion')
  f.listeners[0]()
  f.inject()
  assert.equal(f.routes.size, 0); assert.equal(f.tools.size, 0); assert.equal(f.disposed.length, 1)
})

test('downloads keep their bodyless GET URL while action and upload POST requests stream', t => {
  const routes = [], cleanup = []
  t.after(() => { for (const fn of cleanup) fn() })
  installMediaWorkbench({
    inject(_dependencies, callback) {
      callback({ connection: { fetch: { register(route) { routes.push(route); return () => {} } } } })
    },
    on(event, callback) { if (event === 'dispose') cleanup.push(callback) },
  }, 'remotion')
  assert.deepEqual(routes.map(({ path, methods, requestBody }) => [path, methods, requestBody]), [
    ['/api/dsh-remotion/workbench', ['GET'], 'buffered'],
    ['/api/dsh-remotion/workbench/actions', ['POST'], 'streaming'],
    ['/api/dsh-remotion/workbench/upload', ['POST'], 'streaming'],
  ])
})
