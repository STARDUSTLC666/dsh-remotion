import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readBoundedJson, waitForPreview } from '../lib/media-runtime.js'

const request = (body, signal) => new Request('http://fixture.test/', { method: 'POST', body, duplex: 'half', signal })

test('oversize JSON stops reading and cancels its producer', async () => {
  let pulls = 0, cancelled = false
  const body = new ReadableStream({ pull(c) { pulls++; c.enqueue(new Uint8Array(4096)); }, cancel() { cancelled = true } }, { highWaterMark: 0 })
  await assert.rejects(readBoundedJson(request(body)), e => e.code === 'BAD_REQUEST')
  assert.equal(cancelled, true); assert.ok(pulls <= 5, String(pulls))
})
test('JSON accepts an exact byte boundary and rejects multibyte overflow', async () => {
  const text = JSON.stringify({ title: '字' })
  const bytes = Buffer.byteLength(text)
  assert.deepEqual(await readBoundedJson(request(text), bytes), { title: '字' })
  await assert.rejects(readBoundedJson(request(text), bytes - 1), e => e.code === 'BAD_REQUEST')
})
test('invalid JSON and UTF-8 get a stable error without quoting the input or retaining the reader', async () => {
  for (const body of ['null', '[]', '1', 'true', 'not-json-fixture', new Uint8Array([0xff])]) {
    const req = request(body)
    await assert.rejects(readBoundedJson(req), { code: 'BAD_REQUEST', message: '请求格式无效。' })
    assert.equal(req.body.locked, false)
  }
})
test('aborting a stalled request cancels the producer and rejects promptly', async () => {
  let cancelled = false
  const controller = new AbortController()
  const body = new ReadableStream({ pull() { return new Promise(() => {}) }, cancel() { cancelled = true } })
  const reading = readBoundedJson(request(body, controller.signal))
  controller.abort(new Error('fixture-abort'))
  await assert.rejects(reading, /fixture-abort/)
  assert.equal(cancelled, true)
})
async function serverFixture(t, handler) {
  const server = createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  return 'http://127.0.0.1:' + server.address().port + '/'
}
test('preview deadline includes a stalled HTTP request', async t => {
  const url = await serverFixture(t, () => {})
  const started = performance.now()
  assert.equal(await waitForPreview(url, new AbortController().signal, () => false, { timeoutMs: 60, pollMs: 10, fetchTimeoutMs: 500 }), false)
  assert.ok(performance.now() - started < 450)
})
test('preview requires an OK response and returns when ready', async t => {
  let calls = 0
  const url = await serverFixture(t, (_q, r) => { calls++; r.writeHead(calls === 1 ? 503 : 200); r.end('fixture') })
  assert.equal(await waitForPreview(url, new AbortController().signal, () => false, { timeoutMs: 1000, pollMs: 5 }), true)
  assert.ok(calls >= 2)
})
test('preview cancellation rejects while a fetch is pending', async t => {
  const url = await serverFixture(t, () => {}), controller = new AbortController()
  const polling = waitForPreview(url, controller.signal, () => false, { timeoutMs: 1000 })
  controller.abort(new Error('fixture-preview-abort'))
  await assert.rejects(polling, /fixture-preview-abort/)
})
test('preview stops polling after child exit without a false ready result', async () => {
  assert.equal(await waitForPreview('http://127.0.0.1:1/', new AbortController().signal, () => true), false)
})

test('bounded JSON does not wait forever for stalled reader cleanup', async () => {
  let cancelled = false
  const body = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array([123, 34, 120, 34, 58, 49, 125])) },
    cancel() { cancelled = true; return new Promise(() => {}) },
  }, { highWaterMark: 0 })
  const settled = await Promise.race([
    readBoundedJson(request(body), 2).then(() => false, error => error.code === 'BAD_REQUEST'),
    new Promise(resolve => setTimeout(() => resolve(false), 50)),
  ])
  assert.equal(settled, true)
  assert.equal(cancelled, true)
})

test('preview readiness does not wait for stalled response cleanup', async t => {
  const original = globalThis.fetch
  let cancelled = false
  t.after(() => { globalThis.fetch = original })
  globalThis.fetch = async () => new Response(new ReadableStream({ cancel() { cancelled = true; return new Promise(() => {}) } }))
  const ready = await Promise.race([
    waitForPreview('http://fixture.test/', new AbortController().signal, () => false),
    new Promise(resolve => setTimeout(() => resolve(false), 50)),
  ])
  assert.equal(ready, true)
  assert.equal(cancelled, true)
})
