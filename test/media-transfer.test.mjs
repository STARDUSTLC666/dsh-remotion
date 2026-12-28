import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, mkdir, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { MediaWorkbench } from '../lib/media-workbench.js'

const fields = { template: 'title', title: 'Transfer checks', body: 'Live preview', format: 'landscape', duration: 3 }
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lAoAAAAASUVORK5CYII=', 'base64')
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'media-transfer-'))
  const w = new MediaWorkbench('hyperframes', dir)
  t.after(async () => { w.dispose(); await rm(dir, { recursive: true, force: true }) })
  const row = await w.store.create(fields)
  const base = 'http://dsh.test' + w.route
  const post = (headers = {}, target = base) => w.fetch(new Request(target + '/actions', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-media': '1', ...headers },
    body: JSON.stringify({ action: 'get', id: row.id }),
  }))
  const upload = (body, extra = {}, signal) => w.fetch(new Request(base + '/upload', {
    method: 'POST', headers: { 'x-project-id': row.id, 'x-file-name': 'photo.png', 'x-dsh-media': '1', 'x-project-revision': '1', ...extra },
    body, signal, duplex: 'half',
  }))
  return { w, row, post, upload, url: base + '?id=' + row.id }
}

test('TLS bridge accepts normalized public Host, default ports and IPv6', async t => {
  const { post } = await setup(t)
  for (const [origin, host] of [['https://demo.test', 'DEMO.TEST:443'], ['https://[::1]', '[::1]:443'], ['http://demo.test:80', 'demo.test:80']]) {
    assert.equal((await post({ origin, host })).status, 200)
  }
  assert.equal((await post({ origin: 'dsh-app://app', 'sec-fetch-site': 'cross-site' })).status, 200)
})

test('rejects malformed origins, cross-site requests and reverse scheme changes', async t => {
  const { post } = await setup(t)
  for (const origin of ['http://dsh.test/', 'http://dsh.test#', 'http://dsh.test?', 'http://@dsh.test', 'https://dsh.test', 'null', '']) {
    assert.equal((await post({ origin })).status, 403, origin)
  }
  assert.equal((await post({ origin: 'http://dsh.test', host: 'dsh.test' }, 'https://dsh.test')).status, 403)
  assert.equal((await post({ 'sec-fetch-site': 'cross-site' })).status, 403)
})

test('JSON media type accepts charset and casing, rejects unrelated JSON prefixes', async t => {
  const { post } = await setup(t)
  assert.equal((await post({ 'content-type': 'Application/JSON; charset=utf-8' })).status, 200)
  assert.equal((await post({ 'content-type': 'application/jsonp' })).status, 400)
})

test('denied actions consume small streams without executing them, bounded even for stalled senders', async t => {
  const { w, url } = await setup(t)
  const req = new Request(url, { method: 'POST', body: JSON.stringify({ action: 'create', fields }) })
  assert.equal((await w.fetch(req)).status, 403)
  assert.ok(req.bodyUsed)
  assert.equal((await w.store.list()).length, 1)
  let cancelled = false
  const pending = new Request(url, { method: 'POST', body: new ReadableStream({ cancel() { cancelled = true; return new Promise(() => {}) } }), duplex: 'half' })
  assert.equal((await w.fetch(pending)).status, 403)
  assert.ok(cancelled)
})

test('incomplete and malformed uploads do not add any files or revisions', async t => {
  const { upload, w, row } = await setup(t)
  for (const extra of [{ 'content-length': '1000' }, { 'content-length': '8' }, { 'content-length': '20971521' }, { 'x-project-revision': '1.0' }]) {
    assert.equal((await upload(png, extra)).status, 400)
  }
  assert.equal((await w.store.get(row.id)).revision, 1)
})

test('abort while reading a stalled upload cancels its producer and keeps the original project', async t => {
  const { upload, w, row } = await setup(t)
  let cancelled = false
  const controller = new AbortController()
  const result = upload(new ReadableStream({ start(c) { c.enqueue(png) }, cancel() { cancelled = true } }), {}, controller.signal)
  await new Promise(resolve => setTimeout(resolve, 25))
  controller.abort()
  assert.equal((await result).status, 408)
  assert.ok(cancelled)
  assert.equal((await w.store.get(row.id)).assets.length, 0)
})

test('fragmented uploads round-trip and changed assets fail on later range reads', async t => {
  const { upload, w, url, row } = await setup(t)
  const response = await upload(new ReadableStream({ start(c) { for (const byte of png) c.enqueue(Uint8Array.of(byte)); c.close() } }))
  assert.equal(response.status, 200)
  const asset = (await response.json()).value.assets[0]
  const get = range => w.fetch(new Request(url + '&kind=asset&asset=' + asset.id, { headers: { range } }))
  assert.deepEqual(Buffer.from(await (await get('Bytes=0-7')).arrayBuffer()), png.subarray(0,8))
  const file = join(await w.store.path(row.id), 'assets', asset.file)
  await writeFile(file, Buffer.alloc(png.length))
  await utimes(file, 1, 1)
  assert.equal((await get('bytes=-3')).status, 409)
})

test('stale source links never silently return an updated source archive', async t => {
  const { w, row, url } = await setup(t)
  await w.store.update(row.id, row.revision, { ...fields, title: 'Newer' })
  assert.equal((await w.fetch(new Request(url + '&kind=source&revision=1'))).status, 409)
  assert.equal((await w.fetch(new Request(url + '&kind=source&revision=2'))).status, 200)
})

test('range reads reject changed MP4 bytes while retaining legacy size checks', async t => {
  const { w, row, url } = await setup(t)
  const id = randomUUID(), dir = join(await w.store.path(row.id), 'runs', id)
  const bytes = Buffer.alloc(300000, 1)
  await mkdir(dir, { recursive: true })
  const file = join(dir, 'final.mp4')
  await writeFile(file, bytes)
  await w.store.edit(row.id, undefined, p => p.renders.push({ id, bytes: bytes.length, revision: 1, created: new Date().toISOString(), sha256: createHash('sha256').update(bytes).digest('hex') }), false)
  const get = () => w.fetch(new Request(url + '&kind=mp4&render=' + id, { headers: { range: 'bytes=2-3' } }))
  assert.deepEqual(Buffer.from(await (await get()).arrayBuffer()), bytes.subarray(2,4))
  await writeFile(file, Buffer.alloc(bytes.length, 2))
  await utimes(file, 2, 2)
  assert.equal((await get()).status, 409)
  await writeFile(file, bytes.subarray(0,5))
  assert.equal((await get()).status, 409)
})
