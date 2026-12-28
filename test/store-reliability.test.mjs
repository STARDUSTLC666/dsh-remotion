import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rename, symlink, lstat, rm, realpath } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MediaStore } from '../lib/media-store.js'
import { movePathsToTrash } from '../lib/trash.js'

const fields = { title: '原始项目', body: '初稿', duration: 5, format: 'landscape', template: 'title' }
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])
const junction = (source, dest) => symlink(source, dest, process.platform === 'win32' ? 'junction' : 'dir')
async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'hf-store-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new MediaStore('hyperframes', root, options), p = await store.create(fields)
  const dir = await store.path(p.id), file = join(dir, 'project.json')
  return { root, store, p, dir, file, upload: () => store.upload(p.id, 1, 'image.png', png) }
}

test('omitting the revision cannot bypass concurrency checks for updates or media changes', async t => {
  const { store, p, upload } = await fixture(t)
  const latest = await upload()
  await assert.rejects(store.update(p.id, undefined, { ...fields, title: 'stale' }), { status: 409 })
  await assert.rejects(store.upload(p.id, undefined, 'another.png', png), { status: 409 })
  await assert.rejects(store.removeAsset(p.id, undefined, latest.assets[0].id), { status: 409 })
  assert.deepEqual(await store.get(p.id), latest)
})

test('a same-revision external save during an edit wins without leaving a temp file', async t => {
  const { store, p, dir, file } = await fixture(t)
  const newer = { ...p, title: '另一个窗口' }
  await assert.rejects(store.edit(p.id, 1, async draft => {
    draft.title = '过期编辑'
    await writeFile(file, JSON.stringify(newer))
  }), { status: 409 })
  assert.deepEqual(await store.get(p.id), newer)
  assert.deepEqual(await readdir(dir), ['project.json'])
})

test('invalid edits cannot overwrite a second project or persist unreadable records', async t => {
  const { store, p } = await fixture(t)
  const other = await store.create({ ...fields, title: 'other' })
  await assert.rejects(store.edit(p.id, 1, draft => { draft.id = other.id }), { code: 'PROJECT_CORRUPT' })
  await assert.rejects(store.edit(p.id, 1, draft => { draft.revision = Number.MAX_SAFE_INTEGER }), { code: 'PROJECT_CORRUPT' })
  await assert.rejects(store.edit(p.id, 1, draft => { draft.note = 'x'.repeat(66000) }), { code: 'PROJECT_TOO_LARGE' })
  assert.deepEqual(await store.get(other.id), other)
  assert.deepEqual(await store.get(p.id), p)
})

test('uploaded bytes are frozen before waiting for the project lock', async t => {
  const { store, p } = await fixture(t)
  const mutable = Buffer.from(png)
  const pending = store.upload(p.id, 1, 'image.png', mutable)
  mutable.fill(0)
  const saved = await pending
  assert.deepEqual(await store.assetBytes(p.id, saved.assets[0]), png)
})

test('a restored project detects same-size substitutions and missing media', async t => {
  const { store, p, dir, upload } = await fixture(t)
  const saved = await upload(), asset = saved.assets[0], path = join(dir, 'assets', asset.file)
  assert.equal(asset.sha256, createHash('sha256').update(png).digest('hex'))
  await store.archive(p.id, 2)
  await store.archive(p.id, 2, true)
  assert.deepEqual((await store.snapshot(p.id, 2)).assets.get(asset.file), png)
  await writeFile(path, Buffer.alloc(png.length))
  await assert.rejects(store.snapshot(p.id, 2), { code: 'ASSET_CHANGED' })
  await rm(path)
  await assert.rejects(store.snapshot(p.id, 2), { code: 'ASSET_CHANGED' })
  assert.equal((await store.removeAsset(p.id, 2, asset.id)).assets.length, 0)
})

test('older records without a hash still open, malformed hashes and duplicate ids are isolated', async t => {
  const { store, p, file, upload } = await fixture(t)
  const old = await upload()
  delete old.assets[0].sha256
  await writeFile(file, JSON.stringify(old))
  assert.equal((await store.snapshot(p.id, 2)).assets.size, 1)
  const asset = old.assets[0]
  const render = { id: randomUUID(), created: old.updated, revision: 2, bytes: 128 }
  for (const delta of [
    { assets: [asset, asset] }, { assets: [{ ...asset, sha256: 'bad' }] }, { assets: [{ ...asset, kind: 'audio' }] },
    { renders: [render, render] }, { renders: [{ ...render, sha256: 'bad' }] }, { renders: [{ ...render, revision: 3 }] },
  ]) {
    await writeFile(file, JSON.stringify({ ...old, ...delta }))
    await assert.rejects(store.get(p.id), { code: 'PROJECT_CORRUPT' })
    assert.equal((await store.listWithWarnings()).corrupted[0].id, p.id)
  }
})

test('an assets directory junction cannot redirect reads or deletions', async t => {
  const { store, p, dir, upload } = await fixture(t)
  const asset = (await upload()).assets[0]
  const other = await store.create(fields), target = join(await store.path(other.id), 'assets')
  const source = join(dir, 'assets')
  await rename(source, target)
  await junction(target, source)
  await assert.rejects(store.snapshot(p.id, 2), { code: 'STORAGE_UNSAFE' })
  await assert.rejects(store.removeAsset(p.id, 2, asset.id), { code: 'STORAGE_UNSAFE' })
  assert.deepEqual(await readFile(join(target, asset.file)), png)
  assert.equal((await store.get(p.id)).revision, 2)
})

test('run cleanup cannot unlink a runtime junction in another project', async t => {
  let attempted = false
  const { root, store, dir, p } = await fixture(t, { trashPath: async () => { attempted = true; return { moved: true } } })
  const run = join(root, 'another-run'), mods = join(root, 'shared')
  await mkdir(run); await mkdir(mods); await mkdir(join(dir, 'runs'))
  await junction(run, join(dir, 'runs', randomUUID()))
  await junction(mods, join(run, 'node_modules'))
  await assert.rejects(store.trash(p.id, 1, false), { code: 'STORAGE_UNSAFE' })
  assert.ok((await lstat(join(run, 'node_modules'))).isSymbolicLink())
  assert.equal(attempted, false)
})

test('trash holds the project lock through the OS move, preventing a concurrent save', async t => {
  const entered = Promise.withResolvers(), resume = Promise.withResolvers()
  const { store, root, p } = await fixture(t, { trashPath: async dir => {
    entered.resolve()
    await resume.promise
    await rm(dir, { recursive: true })
    return { moved: true }
  } })
  const pending = store.trash(p.id, 1, false)
  await entered.promise
  const other = new MediaStore('hyperframes', root)
  const saving = other.update(p.id, 1, { ...fields, title: 'new' }).then(() => 'saved', error => error.code)
  try { await new Promise(resolve => setTimeout(resolve, 90)) }
  finally { resume.resolve(); await pending }
  assert.notEqual(await saving, 'saved')
})

test('a silent trash failure never reports a successful deletion', async t => {
  const { store, p } = await fixture(t, { trashPath: async () => ({ moved: false }) })
  await assert.rejects(store.trash(p.id, 1, false), { status: 409 })
  assert.deepEqual(await store.get(p.id), p)
  assert.equal((await store.update(p.id, 1, fields)).revision, 2)
})

test('an I/O failure cannot cause a healthy project to be trashed as corrupt', async t => {
  let attempted = false
  const { store, p } = await fixture(t, { trashPath: async () => { attempted = true; return { moved: true } } })
  t.mock.method(store, 'get', async () => { throw Object.assign(new Error('temporary'), { code: 'EIO' }) })
  await assert.rejects(store.trashCorrupted([{ id: p.id }]), { code: 'EIO' })
  assert.equal(attempted, false)
})

test('a plain file named like a project is not a corrupt directory or a symlink', async t => {
  const { store, root } = await fixture(t, { trashPath: async () => assert.fail('unexpected trash request') })
  const id = randomUUID(), file = join(root, 'projects', id)
  await writeFile(file, 'keep')
  await assert.rejects(store.trashCorrupted([{ id }]), { code: 'STORAGE_UNSAFE', message: /损坏工程目录/ })
  assert.equal(await readFile(file, 'utf8'), 'keep')
})

test('the Linux trash fallback does not touch a replacement directory after a failed native move', { skip: process.platform !== 'linux' }, async t => {
  const { root, dir } = await fixture(t)
  const prior = { PATH: process.env.PATH, XDG_DATA_HOME: process.env.XDG_DATA_HOME }
  t.after(() => { for (const [k, v] of Object.entries(prior)) if (v === undefined) delete process.env[k]; else process.env[k] = v })
  process.env.PATH = root
  process.env.XDG_DATA_HOME = root
  await writeFile(join(root, 'gio'), '#!/bin/sh\n/bin/mv "$3" "$3.saved"\n/bin/mkdir "$3"\nexit 1\n', { mode: 0o700 })
  await assert.rejects(movePathsToTrash([dir]), /修改/)
  assert.equal((await lstat(dir)).isDirectory(), true)
})

test('render-only edits cannot replace content without changing the revision', async t => {
  const { store, p } = await fixture(t)
  await assert.rejects(store.edit(p.id, undefined, draft => { draft.title = 'lost' }, false), { status: 409 })
  const edited = await store.update(p.id, 1, { ...fields, title: 'second' })
  const rendered = await store.edit(p.id, undefined, draft => {
    draft.renders.push({ id: randomUUID(), revision: 1, created: p.updated, bytes: 100 })
  }, false)
  assert.equal(rendered.revision, 2)
  assert.equal(rendered.title, edited.title)
  assert.equal(rendered.renders[0].revision, 1)
})

test('an aliased data root accepts resolved browser paths, but not links beneath that root', async t => {
  const { root } = await fixture(t)
  const real = join(root, 'data-real'), alias = join(root, 'data-link')
  await mkdir(real)
  await junction(real, alias)
  const store = new MediaStore('hyperframes', alias)
  const runtime = join(alias, 'runtime')
  await mkdir(runtime)
  const file = join(runtime, 'chrome-headless-shell.exe')
  await writeFile(file, 'browser fixture')
  await store.checkPath(file)
  await store.checkPath(await realpath(file))
  const link = join(alias, 'other-runtime')
  await junction(runtime, link)
  await assert.rejects(store.checkPath(join(link, 'chrome-headless-shell.exe')), { code: 'STORAGE_UNSAFE' })
  await assert.rejects(store.checkPath(root), { code: 'STORAGE_UNSAFE' })
})
