import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, rm, writeFile, readFile, symlink } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { MediaWorkbench } from '../lib/media-workbench.js'
import { MEDIA_VERSIONS } from '../lib/media-templates.js'

const video = Buffer.alloc(1024 * 1024 + 7, 19)
video.write('ftyp', 4)
async function until(fn) {
  const end = Date.now() + 5000
  while (!fn()) {
    if (Date.now() > end) throw new Error('fixture timed out')
    await delay(10)
  }
}
async function fixture(t, engine = 'hyperframes') {
  const root = await mkdtemp(join(tmpdir(), 'dsh-job-'))
  const w = new MediaWorkbench(engine, root, engine === 'remotion' ? { installed: join(root, 'host-hyperframes') } : undefined)
  t.after(async () => {
    w.dispose()
    await until(() => ![...w.jobs.values()].some(j => j.view.state === 'running'))
    await rm(root, { recursive: true, force: true })
  })
  const p = await w.store.create({ template: 'title', title: 'Fixture', body: 'Video', format: 'landscape', duration: 3 })
  const browserPath = join(w.runtime, 'chrome-headless-shell.exe'), version = MEDIA_VERSIONS[engine]
  const stamp = join(w.runtime, 'ready.json'), runs = join(await w.store.path(p.id), 'runs')
  const pkg = join(w.runtime, 'node_modules', engine === 'remotion' ? '@remotion/cli' : 'hyperframes')
  await mkdir(pkg, { recursive: true })
  if (engine === 'hyperframes') {
    const gsap = join(w.runtime, 'node_modules/gsap/dist')
    await mkdir(join(pkg, 'bin'))
    await mkdir(gsap, { recursive: true })
    await writeFile(join(gsap, 'gsap.min.js'), 'fixture')
  }
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ version }))
  await writeFile(browserPath, 'fixture')
  await writeFile(stamp, JSON.stringify({ version, browserPath, prerequisites: engine === 'hyperframes' ? 2 : undefined }))
  const cli = join(pkg, engine === 'remotion' ? 'remotion-cli.js' : 'bin/hyperframes.mjs')
  await writeFile(cli, 'process.exit(0)')
  const start = kind => w.start(kind, p.id, p.revision)
  const finish = async job => { await until(() => w.job(job.id).state !== 'running'); return w.job(job.id) }
  const fakeRender = (write = dir => writeFile(join(dir, 'final.mp4'), video)) => {
    w.run = async (_job, _file, args, dir) => { if (args.includes('render')) await write(dir) }
  }
  return { w, p, root, stamp, runs, cli, start, finish, fakeRender }
}

test('Remotion upgrades preserve the private CLI, legacy stamp and hashless MP4s alongside verified renders', async t => {
  const { w, p, runs, cli, start, finish } = await fixture(t, 'remotion')
  const env = await w.environment()
  assert.equal(env.ready, true)
  assert.equal(env.installed, false)
  const legacy = { id: randomUUID(), revision: p.revision, created: p.updated, bytes: video.length }
  await mkdir(join(runs, legacy.id), { recursive: true })
  await writeFile(join(runs, legacy.id, 'final.mp4'), video)
  await writeFile(join(await w.store.path(p.id), 'project.json'), JSON.stringify({ ...p, renders: [legacy] }))
  await writeFile(cli, `
    const assert = require('node:assert/strict'), fs = require('node:fs')
    assert.deepEqual(process.argv.slice(2, 5), ['render', 'src/index.jsx', 'ManagedVideo'])
    assert.equal(process.argv[process.argv.indexOf('--chrome-mode') + 1], 'headless-shell')
    assert.equal(fs.realpathSync('node_modules/@remotion/cli/remotion-cli.js'), fs.realpathSync(__filename))
    fs.copyFileSync('../${legacy.id}/final.mp4', process.argv[5])
  `)
  const result = await finish(await start('render'))
  assert.equal(result.state, 'done', result.stage)
  const [current, previous] = (await w.store.get(p.id)).renders
  assert.deepEqual(previous, legacy)
  assert.equal(current.sha256, createHash('sha256').update(video).digest('hex'))
  assert.deepEqual(await readdir(join(runs, result.id)), ['final.mp4'])
  for (const render of [previous, current]) {
    const url = 'http://dsh.test' + w.route + '?kind=mp4&id=' + p.id + '&render=' + render.id
    const response = await w.fetch(new Request(url, { headers: { range: 'bytes=4-7' } }))
    assert.equal(response.status, 206)
    assert.equal(await response.text(), 'ftyp')
  }
  assert.ok((await w.environment()).ready)
})

test('an early clean exit of the foreground preview is a failure, never a completed preview', async t => {
  const { start, finish, runs } = await fixture(t)
  const result = await finish(await start('preview'))
  assert.equal(result.state, 'failed')
  assert.match(result.stage, /预览/)
  assert.deepEqual(await readdir(runs), [])
})

test('one local slot rejects preview/render conflicts before loading a second snapshot', async t => {
  const { w, start } = await fixture(t)
  const first = start('preview')
  await assert.rejects(start('render'), { code: 'JOB_CONFLICT', status: 409 })
  w.cancel((await first).id)
})

test('preview cancellation waits for renderer shutdown before releasing files and lock', async t => {
  const { w, start, finish, runs } = await fixture(t)
  let ready = false, closed = false
  w.run = async (job, _file, args) => {
    if (!args.includes('preview')) return
    await new Promise(resolve => { job.controller.signal.addEventListener('abort', resolve, { once: true }); ready = true })
    await delay(100)
    closed = true
  }
  const job = await start('preview')
  await until(() => ready)
  w.cancel(job.id)
  assert.equal((await finish(job)).state, 'cancelled')
  assert.equal(closed, true)
  assert.deepEqual(await readdir(runs), [])
})

test('immediate prepare cancellation keeps a previous verified stamp', async t => {
  const { w, start, finish, stamp } = await fixture(t)
  const before = await readFile(stamp)
  const job = await start('prepare')
  w.cancel(job.id)
  assert.equal((await finish(job)).state, 'cancelled')
  assert.deepEqual(await readFile(stamp), before)
})

test('cancellation while queued for a project write leaves no output or receipt', async t => {
  const { w, p, start, finish, runs, fakeRender } = await fixture(t)
  fakeRender()
  const edit = w.store.edit.bind(w.store)
  w.store.edit = (...args) => { w.cancel(job.id); return edit(...args) }
  const job = await start('render')
  const result = await finish(job)
  assert.equal(result.state, 'cancelled')
  assert.equal(result.output, undefined)
  assert.deepEqual((await w.store.get(p.id)).renders, [])
  assert.deepEqual(await readdir(runs), [])
})

test('a committed output stays done during cleanup, includes the entire file digest and no scratch files', async t => {
  const { w, p, start, finish, runs, fakeRender } = await fixture(t)
  fakeRender(async dir => {
    await writeFile(join(dir, 'final.mp4'), video)
    await writeFile(join(dir, '.renderer-temporary'), 'scratch')
  })
  const prune = w.pruneRunWorkdir.bind(w)
  w.pruneRunWorkdir = dir => { w.cancel(job.id); return prune(dir) }
  const job = await start('render')
  const result = await finish(job)
  assert.equal(result.state, 'done')
  assert.equal(result.output, job.id)
  const [render] = (await w.store.get(p.id)).renders
  assert.equal(render.sha256, createHash('sha256').update(video).digest('hex'))
  assert.equal(render.bytes, video.length)
  assert.deepEqual(await readdir(join(runs, job.id)), ['final.mp4'])
})

test('a linked MP4 cannot become a render receipt', { skip: process.platform === 'win32' }, async t => {
  const { w, p, root, start, finish, fakeRender } = await fixture(t)
  const original = join(root, 'original.mp4')
  await writeFile(original, video)
  fakeRender(dir => symlink(original, join(dir, 'final.mp4')))
  const result = await finish(await start('render'))
  assert.equal(result.state, 'failed')
  assert.deepEqual((await w.store.get(p.id)).renders, [])
  assert.deepEqual(await readFile(original), video)
})

test('a stale environment observed before a different instance invalidated the stamp is rechecked under lock', async t => {
  const { w, stamp, start, finish, fakeRender } = await fixture(t)
  const snapshot = w.store.snapshot.bind(w.store)
  w.store.snapshot = async (...args) => {
    const result = await snapshot(...args)
    await rm(stamp)
    return result
  }
  let calls = 0
  fakeRender()
  const run = w.run
  w.run = (...args) => { calls++; return run(...args) }
  assert.equal((await finish(await start('render'))).state, 'failed')
  assert.equal(calls, 0)
})

test('cancelling a POSIX worker still closes inherited pipes after the CLI leader exits', { skip: process.platform === 'win32' }, async t => {
  const { w, root } = await fixture(t)
  const job = { controller: new AbortController(), view: { lines: [] } }
  const command = "const child = require('node:child_process').spawn(process.execPath, ['-e','setTimeout(()=>{},2000)'], {stdio:'inherit'}); child.unref()"
  const run = w.run(job, process.execPath, ['-e', command], root)
  const pending = assert.rejects(run, { code: 'JOB_CANCELLED' })
  await until(() => job.child?.exitCode === 0)
  const start = performance.now()
  job.controller.abort()
  await pending
  assert.ok(performance.now() - start < 1200)
})

test('preview probes accept same-origin redirects only and never follow a different service', async t => {
  const { createServer } = await import('node:http')
  const { waitForPreview } = await import('../lib/media-runtime.js')
  const server = async handler => {
    const http = createServer(handler)
    await new Promise(resolve => http.listen(0, '127.0.0.1', resolve))
    t.after(() => { http.closeAllConnections(); http.close() })
    return 'http://127.0.0.1:' + http.address().port
  }
  let sent = false
  const alternate = await server((_, res) => { sent = true; res.end('false positive') })
  const base = await server((req, res) => {
    if (req.url === '/ready') return res.end('studio')
    res.writeHead(302, { location: req.url === '/other' ? alternate : '/ready' })
    res.end()
  })
  const probe = path => waitForPreview(base + path, new AbortController().signal, () => false, { timeoutMs: 300, pollMs: 30 })
  assert.equal(await probe('/studio'), true)
  assert.equal(await probe('/other'), false)
  assert.equal(sent, false)
})

test('late cancel and dispose cannot overwrite a timeout while the job waits for a write lock', async t => {
  const { w, start, finish, fakeRender } = await fixture(t)
  fakeRender()
  const edit = w.store.edit.bind(w.store)
  w.store.edit = (...args) => {
    const active = w.jobs.get(job.id)
    active.abortReason = 'timeout'
    active.controller.abort()
    w.cancel(job.id)
    w.dispose()
    return edit(...args)
  }
  const job = await start('render')
  const result = await finish(job)
  assert.equal(result.state, 'failed')
  assert.equal(result.stageCode, 'timeout')
  assert.match(result.stage, /超时/)
})
