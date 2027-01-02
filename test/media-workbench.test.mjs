import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, stat, rm, symlink, readdir, realpath } from 'node:fs/promises'
import { join, resolve, dirname, relative, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'
import { MediaStore } from '../lib/media-store.js'
import { MediaWorkbench, installMediaWorkbench, installedHyperframes } from '../lib/media-workbench.js'
import { projectSources, validateFields, MEDIA_VERSIONS } from '../lib/media-templates.js'
const testRoot = dirname(fileURLToPath(import.meta.url))
const fields = { template: 'title', title: '清晰交付', body: '编辑、预览、导出。', format: 'landscape', duration: 3 }
test('official host output contract permits both media tools and keeps uninstall hooks', () => {
  const registered = [], cleanup = [], carriers = []
  const ctx = {
    tools: { register(tool) {
      assert.ok(tool.output?.schema && typeof tool.output.render === 'function', 'DSH requires structured output with a renderer')
      registered.push(tool); return () => registered.splice(registered.indexOf(tool), 1)
    } },
    on(event, fn) { if (event === 'dispose') cleanup.push(fn) },
    inject(_deps, fn) { fn({ connection: { fetch: { register(route) { carriers.push(route) } } } }) },
  }
  installMediaWorkbench(ctx, 'hyperframes')
  assert.deepEqual(registered.map(t => t.name), ['hyperframes_project', 'hyperframes_render'])
  assert.equal(carriers.length, 3)
  assert.match(registered[0].output.render({}, { projects: [], environment: { ready: false } })[0].text, /显式准备/)
  for (const fn of cleanup) fn()
  assert.equal(registered.length, 0)
})
const png = Buffer.from([137,80,78,71,13,10,26,10,1,2,3])
test('archiving is reversible, preserves media and rendered bytes, and requires confirmation and current revision', async t => {
  const {store,workbench:w} = await fixture(t)
  const p = await store.create(fields), uploaded = await store.upload(p.id,p.revision,'sample.png',png)
  const renderId = 'e0ce5e94-fc3a-4e8f-9e63-398baf289347', runDir = join(await store.path(p.id),'runs',renderId)
  await mkdir(runDir,{recursive:true});await writeFile(join(runDir,'final.mp4'),'preserved rendered bytes')
  assert.equal((await request(w,{action:'archive',id:p.id,revision:uploaded.revision})).status,400)
  assert.equal((await request(w,{action:'archive',id:p.id,revision:p.revision,confirmed:true})).status,409)
  const archived = await request(w,{action:'archive',id:p.id,revision:uploaded.revision,confirmed:true});assert.equal(archived.status,200)
  assert.equal((await store.list()).length,0);assert.equal((await store.list(true))[0].revision,uploaded.revision)
  assert.deepEqual(await readFile(join(await store.path(p.id,true),'assets',uploaded.assets[0].file)),png)
  assert.equal(await readFile(join(await store.path(p.id,true),'runs',renderId,'final.mp4'),'utf8'),'preserved rendered bytes')
  assert.equal((await request(w,{action:'restore',id:p.id,revision:uploaded.revision,confirmed:true})).status,200)
  assert.equal((await store.list(true)).length,0);assert.equal((await store.list()).length,1)
  assert.equal(await readFile(join(runDir,'final.mp4'),'utf8'),'preserved rendered bytes')
  assert.equal((await request(w,{action:'archive',id:'../../outside',revision:1,confirmed:true})).status,400)
})
async function fixture(t, engine = 'remotion', options = undefined) {
  const root = await mkdtemp(join(testRoot, '.media-fixture-')), workbench = new MediaWorkbench(engine, root, options)
  t.after(async () => { workbench.dispose(); for (let i = 0; i < 100 && [...workbench.jobs.values()].some(j => j.view.state === 'running'); i++) await new Promise(r => setTimeout(r, 20)); const rel = relative(resolve(testRoot), resolve(root)); assert.ok(rel && !rel.startsWith('..') && !isAbsolute(rel)); await rm(root, { recursive: true, force: true }) })
  return { root, store: workbench.store, workbench }
}
const request = (w, body, extra = {}) => w.fetch(new Request('http://dsh.test' + w.route, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-media': '1', ...extra }, body: JSON.stringify(body) }))
async function finished(w, id) { for (let i = 0; i < 300; i++) { const j = w.job(id); if (j.state !== 'running') return j; await new Promise(r => setTimeout(r, 10)) } throw new Error('Fixture job did not finish') }
async function fakeRuntime(w, source) {
  const pkg = join(w.runtime, 'node_modules/@remotion/cli'); await mkdir(pkg, { recursive: true })
  const browserPath = join(w.runtime, 'fake-browser'); await writeFile(browserPath, 'owned browser fixture')
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ version: MEDIA_VERSIONS.remotion })); await writeFile(join(w.runtime, 'ready.json'), JSON.stringify({ version: MEDIA_VERSIONS.remotion, browserPath }))
  await writeFile(join(pkg, 'remotion-cli.js'), source)
}
test('preview readiness probes cancel non-ready and ready response bodies for both engines', async t => {
  for (const engine of ['hyperframes', 'remotion']) {
    await t.test(engine, async t => {
      const { workbench: w, store } = await fixture(t, engine), project = await store.create(fields)
      const source = `if(process.argv[2]==='init')process.exit(0);const http=process.getBuiltinModule('node:http');const i=process.argv.indexOf('--port');http.createServer((_q,r)=>r.end('ready')).listen(Number(process.argv[i+1]),'127.0.0.1')`
      const browserPath = join(w.runtime, 'chrome-headless-shell.exe')
      await mkdir(w.runtime, { recursive: true }); await writeFile(browserPath, 'fixture')
      if (engine === 'hyperframes') {
        const pkg = join(w.runtime, 'node_modules/hyperframes'), cli = join(pkg, 'bin/hyperframes.mjs')
        await mkdir(dirname(cli), { recursive: true }); await writeFile(join(pkg, 'package.json'), JSON.stringify({ version: MEDIA_VERSIONS.hyperframes }))
        await writeFile(cli, source); await mkdir(join(w.runtime, 'node_modules/gsap/dist'), { recursive: true }); await writeFile(join(w.runtime, 'node_modules/gsap/dist/gsap.min.js'), '')
        await writeFile(join(w.runtime, 'ready.json'), JSON.stringify({ version: MEDIA_VERSIONS.hyperframes, browserPath, prerequisites: 2 }))
      } else {
        await fakeRuntime(w, source)
        await writeFile(join(w.runtime, 'ready.json'), JSON.stringify({ version: MEDIA_VERSIONS.remotion, browserPath }))
      }
      const originalFetch = globalThis.fetch, cancelled = [], jobIds = []
      let attempts = 0
      globalThis.fetch = async () => {
        const status = attempts++ === 0 ? 503 : 200
        return new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1])) }, cancel() { cancelled.push(status) } }), { status })
      }
      try {
        const job = await w.start('preview', project.id, project.revision); jobIds.push(job.id)
        for (let i = 0; i < 1500 && attempts < 2 && w.job(job.id).state === 'running'; i++) await new Promise(resolve => setTimeout(resolve, 10))
        assert.equal(attempts, 2, 'probe should retry once before readiness')
        assert.deepEqual(cancelled, [503, 200])
      } finally {
        globalThis.fetch = originalFetch
        for (const id of jobIds) { w.cancel(id); await finished(w, id) }
      }
    })
  }
})
test('project revisions persist and competing writers cannot silently overwrite', async t => {
  const { store, root } = await fixture(t), p = await store.create(fields), other = new MediaStore('remotion', root)
  const results = await Promise.allSettled([store.update(p.id, p.revision, { ...fields, title: '窗口一' }), other.update(p.id, p.revision, { ...fields, title: '窗口二' })])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1); assert.equal(results.filter(r => r.status === 'rejected')[0].reason.status, 409)
  assert.equal((await other.get(p.id)).revision, 2)
})

test('归档释放 30 项上限；满额恢复失败时归档原件保持完整', async t => {
  const { store } = await fixture(t), p = await store.create(fields)
  await store.archive(p.id, p.revision)
  for (let i = 0; i < 30; i++) await store.create({ ...fields, title: '工程 ' + i })
  await assert.rejects(store.create(fields), /先归档/)
  await assert.rejects(store.archive(p.id, p.revision, true), error => error.status === 409)
  assert.equal((await store.get(p.id, true)).title, fields.title)
  const active = (await store.list())[0]; await store.archive(active.id, active.revision)
  await store.archive(p.id, p.revision, true)
  assert.equal((await store.list()).length, 30)
})
test('bad and oversized fields fail before creating projects; damaged records are preserved', async t => {
  const { store } = await fixture(t)
  for (const input of [{ ...fields, title: '' }, { ...fields, duration: 31 }, { ...fields, template: '__proto__' }, { ...fields, format: '__proto__' }, { ...fields, body: 'x'.repeat(361) }]) assert.throws(() => validateFields(input))
  const p = await store.create(fields), path = join(await store.path(p.id), 'project.json'); await writeFile(path, '{bad')
  await assert.rejects(store.get(p.id)); assert.equal(await readFile(path, 'utf8'), '{bad')
})
test('a failed initial project save cannot leave an empty directory that blocks the project list', async t => {
  const {root, store} = await fixture(t), original = store.write
  store.write = async () => { throw Object.assign(new Error('fixture storage full'), {code:'ENOSPC'}) }
  await assert.rejects(store.create(fields), /storage full/)
  assert.deepEqual(await readdir(join(root, 'projects')), [])
  store.write = original
  const project = await store.create(fields)
  assert.equal((await store.list())[0].id, project.id)
})
test('uploads validate content, enforce one music/video, and never use supplied paths', async t => {
  const { store } = await fixture(t), p = await store.create(fields)
  await assert.rejects(store.upload(p.id, p.revision, 'page.png', Buffer.from('<html>')), /PNG/)
  const updated = await store.upload(p.id, p.revision, '../hero.png', png)
  assert.match(updated.assets[0].file, /^[a-f0-9-]+\.png$/); assert.deepEqual(await store.assetBytes(p.id, updated.assets[0]), png)
  const wav = Buffer.alloc(44); wav.write('RIFF'); wav.write('WAVE', 8)
  const music = await store.upload(p.id, updated.revision, 'music.wav', wav)
  await assert.rejects(store.upload(p.id, music.revision, 'other.wav', wav), /背景音频/)
  const removed = await store.removeAsset(p.id, music.revision, updated.assets[0].id); assert.equal(removed.assets.length, 1)
})
test('managed upload removal unlinks its own reference without deleting a symlink target', async t => {
  const { store, root } = await fixture(t), p = await store.create(fields), updated = await store.upload(p.id, p.revision, 'hero.png', png)
  const file = join(await store.path(p.id), 'assets', updated.assets[0].file), original = join(root, 'original.png'); await writeFile(original, png); await rm(file)
  try { await symlink(original, file) } catch (e) { if (e.code === 'EPERM') { t.skip('Windows file symlink creation is unavailable'); return } throw e }
  await store.removeAsset(p.id, updated.revision, updated.assets[0].id); assert.deepEqual(await readFile(original), png)
})
test('an assets junction cannot redirect an upload into another project directory', async t => {
  const { store } = await fixture(t), project = await store.create(fields), other = await store.create(fields)
  const dir = await store.path(project.id), otherDir = await store.path(other.id)
  // The target is inside the plugin root: confinement must also protect project ownership.
  await symlink(otherDir, join(dir, 'assets'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(store.upload(project.id, project.revision, 'fixture.png', png), /链接|目录|素材/)
  assert.equal((await store.get(project.id)).assets.length, 0)
  const entries = await readdir(otherDir)
  assert.deepEqual(entries, ['project.json'])
})
test('snapshots preserve exact assets while later edits leave prior output visibly stale', async t => {
  const { store } = await fixture(t), p = await store.create(fields), uploaded = await store.upload(p.id, p.revision, 'hero.png', png)
  const snapshot = await store.snapshot(p.id, uploaded.revision); await store.removeAsset(p.id, uploaded.revision, uploaded.assets[0].id)
  assert.deepEqual(snapshot.assets.get(uploaded.assets[0].file), png)
  await assert.rejects(store.snapshot(p.id, uploaded.revision), e => e.status === 409)
})
test('image order persists atomically, preserving mixed media, uploaded bytes and previous snapshots', async t => {
  const { store, root } = await fixture(t); let p = await store.create({ ...fields, template: 'slideshow', duration: 6 })
  const wav = Buffer.alloc(44); wav.write('RIFF'); wav.write('WAVE', 8)
  for (const [name, bytes] of [['a.png',png],['music.wav',wav],['b.png',png],['c.png',png]]) p = await store.upload(p.id,p.revision,name,bytes)
  p = await store.edit(p.id,p.revision,current=>{current.renders.push({id:current.id,revision:current.revision,bytes:9,created:new Date().toISOString()})},false)
  const before = await store.snapshot(p.id,p.revision), ids = p.assets.filter(a=>a.kind==='image').map(a=>a.id), music = p.assets[1]
  const result = await store.reorderImages(p.id,p.revision,[...ids].reverse())
  assert.equal(result.revision,p.revision+1);assert.deepEqual(result.assets.map(a=>a.id),[ids[2],music.id,ids[1],ids[0]])
  for(const asset of result.assets)assert.deepEqual(await store.assetBytes(p.id,asset),before.assets.get(asset.file))
  assert.deepEqual(before.project.assets,p.assets);assert.deepEqual(result.renders,p.renders)
  assert.deepEqual((await new MediaStore('remotion',root).get(p.id)).assets,result.assets)
  const same = await store.reorderImages(p.id,result.revision,[...ids].reverse());assert.equal(same.revision,result.revision)
  const sources = projectSources(result,'hyperframes');assert.ok(sources['compositions/scene-0.html'].includes(result.assets[0].file))
})
test('invalid image orders cannot lose media or overwrite a competing revision', async t => {
  const { store, workbench } = await fixture(t);let p = await store.create(fields)
  for(const name of ['a.png','b.png'])p=await store.upload(p.id,p.revision,name,png)
  const ids=p.assets.map(a=>a.id),file=join(await store.path(p.id),'project.json'),before=await readFile(file)
  for(const imageIds of [null,{},[],[ids[0]],[ids[0],ids[0]],['../../foreign',ids[1]],[1,ids[1]]]){
    const response=await request(workbench,{action:'reorderImages',id:p.id,revision:p.revision,imageIds});assert.equal(response.status,400);assert.deepEqual(await readFile(file),before)
  }
  assert.equal((await request(workbench,{action:'reorderImages',id:p.id,imageIds:ids})).status,400)
  const response=await request(workbench,{action:'reorderImages',id:p.id,revision:p.revision,imageIds:[...ids].reverse()});assert.equal(response.status,200)
  const latest=await readFile(file),stale=await request(workbench,{action:'reorderImages',id:p.id,revision:p.revision,imageIds:ids});assert.equal(stale.status,409);assert.deepEqual(await readFile(file),latest)
})
test('templates escape user text, stay offline and reject an unreadably fast slideshow', async t => {
  const { store } = await fixture(t), p = await store.create({ ...fields, title: '<script>alert(1)</script>' })
  const source = projectSources(p, 'hyperframes'), html = source['compositions/scene-0.html']; assert.ok(html.includes('&lt;script&gt;')); assert.ok(!html.includes('<script>alert(1)</script>')); assert.ok(!html.includes('https://'))
  assert.match(source['index.html'], /class="clip" data-composition-id="scene-0" data-composition-src=/)
  // The official subcomposition scoper special-cases #root. A root class selector is rejected by its lint.
  assert.match(html, /<div id="root" data-composition-id="scene-0"/)
  assert.match(html, /#root\{position:relative/)
  assert.doesNotMatch(html, /class="canvas"/)
  assert.doesNotMatch(html, /src="\.\.\//)
  // Compiled subcompositions share the page. Initializing a child must retain parent and sibling timelines.
  assert.match(html, /window\.__timelines=window\.__timelines\|\|\{\};/)
  assert.match(source['index.html'], /window\.__timelines=window\.__timelines\|\|\{\};/)
  assert.match(projectSources(p, 'remotion')['src/index.jsx'], /useCurrentFrame/)
  p.template = 'slideshow'; p.assets = Array.from({ length: 4 }, (_, i) => ({ id: String(i), kind: 'image', file: 'a.png' })); assert.throws(() => projectSources(p, 'hyperframes'), /至少需要 8 秒/)
})
test('dense text is fitted or rejected before rendering, with no silently omitted slideshow lines', async t => {
  const { store } = await fixture(t), p = await store.create({ ...fields, title: '标题'.repeat(36), body: '正文'.repeat(180) })
  p.assets = [{ id: 'image', kind: 'image', file: 'a.png' }]
  const data = JSON.parse(projectSources(p, 'remotion')['data.json'])
  assert.ok(data.bodySize < 21)
  p.body = Array.from({ length: 180 }, () => '长').join('\n')
  assert.throws(() => projectSources(p, 'hyperframes'), /可读空间/)
  p.body = '一\n二\n三'; p.template = 'slideshow'; p.duration = 6; p.assets.push({ id: 'image2', kind: 'image', file: 'b.png' })
  assert.throws(() => projectSources(p, 'remotion'), /正文行数/)
})
test('carrier rejects cross-origin and invalid headers, allows DSH desktop origin, and backups contain editable sources', async t => {
  const { workbench: w, store } = await fixture(t), p = await store.create(fields)
  assert.equal((await request(w, { action: 'list' }, { origin: 'http://other.test' })).status, 403)
  assert.equal((await request(w, { action: 'list' }, { origin: 'http://127.0.0.1:12345', host: '127.0.0.1:12345', 'sec-fetch-site': 'same-origin' })).status, 200)
  assert.equal((await request(w, { action: 'list' }, { origin: 'dsh-app://app', host: '127.0.0.1:12345', 'sec-fetch-site': 'cross-site' })).status, 200)
  assert.equal((await request(w, { action: 'list' }, { origin: 'dsh-app://app', host: '127.0.0.1:12345', 'x-dsh-media': '0' })).status, 403)
  assert.equal((await request(w, { action: 'list' }, { origin: 'http://other.test', host: '127.0.0.1:12345', 'sec-fetch-site': 'same-origin' })).status, 403)
  assert.equal((await request(w, { action: 'list' }, { host: '127.0.0.1:12345', 'sec-fetch-site': 'cross-site' })).status, 403)
  assert.equal((await request(w, { action: 'list' }, { origin: 'not-a-url' })).status, 403)
  assert.equal((await request(w, { action: 'list' }, { 'x-dsh-media': '0' })).status, 403)
  const response = await w.fetch(new Request('http://dsh.test' + w.route + '?kind=source&id=' + p.id)), files = unzipSync(new Uint8Array(await response.arrayBuffer()))
  for (const name of ['src/index.jsx','project.json','DESIGN.md','package.json']) assert.ok(files[name], name)
  const desktopGet = await w.fetch(new Request('http://dsh.test' + w.route + '?kind=source&id=' + p.id, { headers: { origin: 'dsh-app://app', 'sec-fetch-site': 'cross-site' } }))
  assert.equal(desktopGet.status, 200)
  assert.equal((await request(w, { action: 'get', id: '../outside' })).status, 400)
})
test('missing dependency gives a useful failure and starts no child process', async t => {
  const { workbench: w, store } = await fixture(t), p = await store.create(fields)
  await assert.rejects(w.start('render', p.id, p.revision), /准备渲染环境/); assert.equal(w.jobs.size, 0)
})
test('a missing prepared browser disables export and does not spawn a renderer', async t => {
  const { workbench: w, store } = await fixture(t), p = await store.create(fields)
  await fakeRuntime(w, 'process.exit(0)'); assert.equal((await w.environment()).ready, true)
  await rm(join(w.runtime, 'fake-browser')); assert.equal((await w.environment()).ready, false)
  await assert.rejects(w.start('render', p.id, p.revision), /准备渲染环境/); assert.equal(w.jobs.size, 0)
})
test('one runtime slot prevents another DSH process from changing dependencies during rendering', async t => {
  const { workbench: w, store, root } = await fixture(t), p = await store.create(fields), other = new MediaWorkbench('remotion', root)
  t.after(() => other.dispose())
  await fakeRuntime(w, `console.log('slot held');setInterval(()=>{},1000);`)
  const render = await w.start('render', p.id, p.revision)
  for(let i=0;i<100&&!w.job(render.id).lines.includes('slot held');i++)await new Promise(r=>setTimeout(r,10))
  const prepare = await other.start('prepare'), end = await finished(other, prepare.id)
  assert.equal(end.state, 'failed'); assert.match(end.stage, /另一个 DSH 实例/)
  assert.equal((await w.environment()).ready, true); w.cancel(render.id); await finished(w, render.id)
})

test('另一个实例渲染期间拒绝归档，取消完成后可以归档', async t => {
  const { workbench: w, store, root } = await fixture(t), p = await store.create(fields), other = new MediaWorkbench('remotion', root)
  t.after(() => other.dispose())
  await fakeRuntime(w, `console.log('archive slot held');setInterval(()=>{},1000);`)
  const render = await w.start('render', p.id, p.revision)
  for (let i=0; i<100 && !w.job(render.id).lines.includes('archive slot held'); i++) await new Promise(r=>setTimeout(r,10))
  const result = await request(other, { action: 'archive', id: p.id, revision: p.revision, confirmed: true })
  assert.notEqual(result.status, 200)
  assert.equal((await store.get(p.id)).title, fields.title)
  w.cancel(render.id); await finished(w, render.id)
  assert.equal((await request(other, { action: 'archive', id: p.id, revision: p.revision, confirmed: true })).status, 200)
})
test('background output is recorded against the rendered revision, with range downloads', async t => {
  const { workbench: w, store } = await fixture(t), p = await store.create(fields)
  await fakeRuntime(w, `const fs=require('node:fs');const b=Buffer.alloc(256);b.write('ftyp',4);setTimeout(()=>fs.writeFileSync('final.mp4',b),100);`)
  const j = await w.start('render', p.id, p.revision); await store.update(p.id, p.revision, { ...fields, title: '较新的编辑' })
  const end = await finished(w, j.id); assert.equal(end.state, 'done'); const current = await store.get(p.id); assert.equal(current.revision, 2); assert.equal(current.renders[0].revision, 1)
  const response = await w.fetch(new Request(`http://dsh.test${w.route}?kind=mp4&id=${p.id}&render=${end.output}`, { headers: { range: 'bytes=4-7' } })); assert.equal(response.status, 206); assert.equal(await response.text(), 'ftyp')
})
test('media downloads stream bounded chunks and support open and suffix byte ranges', async t => {
  const { store, workbench:w } = await fixture(t), p = await store.create(fields)
  const renderId = 'e0ce5e94-fc3a-4e8f-9e63-398baf289347', dir = join(await store.path(p.id), 'runs', renderId)
  const bytes = Buffer.alloc(1024 * 1024, 7); bytes.write('ftyp', 4)
  await mkdir(dir, { recursive:true }); await writeFile(join(dir, 'final.mp4'), bytes)
  await store.edit(p.id, undefined, current => { current.renders.push({ id:renderId, revision:1, bytes:bytes.length, created:new Date().toISOString() }) }, false)
  const url = `http://dsh.test${w.route}?kind=mp4&id=${p.id}&render=${renderId}&download=1`
  const response = await w.fetch(new Request(url)), reader = response.body.getReader()
  assert.equal(response.status, 200); assert.equal(response.headers.get('content-length'), String(bytes.length))
  assert.match(response.headers.get('content-disposition'), /attachment/)
  const first = await reader.read(); assert.ok(first.value.length <= 64 * 1024, 'a download must not buffer the entire media file')
  assert.deepEqual(Buffer.from(first.value), bytes.subarray(0, first.value.length)); await reader.cancel()
  for (const [range, start, end] of [['bytes=4-7', 4, 7], ['bytes=1048570-', 1048570, 1048575], ['bytes=-6', 1048570, 1048575], ['bytes=-2000000', 0, 1048575]]) {
    const part = await w.fetch(new Request(url, { headers:{range} }))
    assert.equal(part.status, 206); assert.equal(part.headers.get('content-range'), `bytes ${start}-${end}/${bytes.length}`)
    assert.match(part.headers.get('content-disposition'), /attachment/)
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(start, end + 1))
  }
  for (const range of ['bytes=-0', 'bytes=1048576-', 'bytes=8-4', 'bytes=0-1,3-4', 'bytes=9007199254740992-']) {
    const part = await w.fetch(new Request(url, { headers:{range} }))
    assert.equal(part.status, 416); assert.equal(part.headers.get('content-range'), `bytes */${bytes.length}`)
  }
})
test('starting a job reserves its kind before loading the environment and releases failed starts', async t => {
  const { store, workbench:w } = await fixture(t), p = await store.create(fields)
  let release
  const environment = new Promise(resolve => { release = resolve })
  w.environment = () => environment
  w.execute = async job => { job.view.state = 'done' }
  const first = w.start('render', p.id, p.revision)
  const competing = assert.rejects(w.start('render', p.id, p.revision), /已有同类任务/)
  const preparing = assert.rejects(w.start('prepare'), /已有同类任务/)
  release({ ready:true }); await Promise.all([first, competing, preparing])
  w.environment = async () => ({ ready:false })
  await assert.rejects(w.start('render', p.id, p.revision), /准备渲染环境/)
  w.environment = async () => ({ ready:true })
  const job = await w.start('render', p.id, p.revision); assert.equal(job.state, 'done')
})
test('unloading during environment checks prevents a delayed job from starting', async t => {
  const { store, workbench:w } = await fixture(t), p = await store.create(fields)
  let release, executions = 0
  w.environment = () => new Promise(resolve => { release = resolve })
  w.execute = async job => { executions++; job.view.state = 'done' }
  const pending = w.start('render', p.id, p.revision)
  w.dispose(); release({ ready:true })
  await assert.rejects(pending, /卸载/); assert.equal(executions, 0)
})
test('cancellation while preparing child directories cannot launch a late process', async t => {
  const { root, workbench:w } = await fixture(t), marker = join(root, 'unexpected-child.txt')
  const job = { controller:new AbortController(), view:{kind:'render', lines:[]} }
  const running = w.run(job, process.execPath, ['-e', 'require("node:fs").writeFileSync(process.argv[1], "unexpected dispatch")', marker], root)
  job.controller.abort(new Error('cancel before launch'))
  await assert.rejects(running)
  assert.equal(await stat(marker).then(() => true, () => false), false, 'cancelled jobs cannot start an installer or renderer')
})
test('failed outputs never become downloadable successful renders', async t => {
  const { workbench: w, store } = await fixture(t), p = await store.create(fields)
  await fakeRuntime(w, `require('node:fs').writeFileSync('final.mp4','not an MP4'.repeat(100));`)
  const job = await w.start('render', p.id, p.revision), end = await finished(w, job.id); assert.equal(end.state, 'failed'); assert.equal((await store.get(p.id)).renders.length, 0)
})
test('cancel and disposal terminate only their child; projects survive with no output receipt', async t => {
  const { workbench: w, store } = await fixture(t), p = await store.create(fields)
  await fakeRuntime(w, `console.log('fixture ready');setInterval(()=>{},1000);`)
  const job = await w.start('render', p.id, p.revision)
  for (let i=0;i<100&&!w.job(job.id).lines.includes('fixture ready');i++) await new Promise(r=>setTimeout(r,10))
  await assert.rejects(w.start('render', p.id, p.revision), /已有/)
  w.cancel(job.id); assert.equal((await finished(w, job.id)).state, 'cancelled'); assert.equal((await store.get(p.id)).renders.length, 0)
  w.dispose(); await assert.rejects(w.start('render', p.id, p.revision), /卸载/)
})
test('renderer child does not inherit model or mailbox secrets', async t => {
  const { workbench: w, store } = await fixture(t), p = await store.create(fields), old = process.env.DEEPSEEK_API_KEY; process.env.DEEPSEEK_API_KEY = 'synthetic-secret'
  t.after(() => { if (old === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = old })
  await fakeRuntime(w, `console.log(process.env.DEEPSEEK_API_KEY||'no-model-secret');console.log(JSON.stringify({home:require('node:os').homedir(),nodeMode:process.env.ELECTRON_RUN_AS_NODE,userConfig:process.env.npm_config_userconfig}));process.exit(2);`)
  const job = await w.start('render', p.id, p.revision), end = await finished(w, job.id); assert.ok(end.lines.some(line=>line.includes('no-model-secret'))); assert.ok(!JSON.stringify(end).includes('synthetic-secret'))
  const env = JSON.parse(end.lines.find(line => line.startsWith('{')))
  assert.equal(env.home, join(w.store.root, 'user-home')); assert.equal(env.nodeMode, '1'); assert.equal(env.userConfig, join(w.store.root, 'local.npmrc'))
})


test('tool text exposes usable project/job ids for progress and cancellation', () => {
  const tools = [];
  installMediaWorkbench({tools:{register(tool){tools.push(tool);return()=>{}}},on(){},inject(){}}, 'hyperframes');
  const tool = tools.find(t => t.name === 'hyperframes_render');
  const text = tool.output.render({}, {id:'638af5ab-cb80-478a-86bf-633c5445f3fb',state:'running',stage:'Downloading'})[0].text;
  assert.match(text, /638af5ab-cb80-478a-86bf-633c5445f3fb/);
  assert.match(text, /action: job/); assert.match(text, /action: cancel/);
  const list = tools[0].output.render({}, {projects:[{id:'project-id',title:'Title',revision:1}]})[0].text;
  assert.match(list, /project-id/);
});
test('missing ffprobe prevents dependency downloads and cannot leave a ready stamp', async t => {
  const {workbench:w} = await fixture(t, 'hyperframes');
  await mkdir(w.runtime,{recursive:true});
  await writeFile(join(w.runtime,'ready.json'),'{"previous":true}');
  const called=[];
  w.run=async (_job,file,args)=>{called.push(file);if(file==='ffprobe')throw new Error('spawn ffprobe ENOENT')};
  const job = await w.start('prepare'), result=await finished(w,job.id);
  assert.equal(result.state,'failed');assert.match(result.stage,/FFprobe/);
  assert.deepEqual(called,['ffmpeg','ffprobe']);
  await assert.rejects(readFile(join(w.runtime,'ready.json')),/ENOENT/);
  assert.equal((await w.environment()).ready,false);
});
test('an explicit browser skips ensure, checks both media binaries and persists verified readiness', async t => {
  const {root,workbench:w} = await fixture(t, 'hyperframes');
  const browser=join(root,'configured-browser.exe');await writeFile(browser,'fixture executable');
  const before=process.env.HYPERFRAMES_BROWSER_PATH; process.env.HYPERFRAMES_BROWSER_PATH=browser;
  t.after(()=>{if(before===undefined)delete process.env.HYPERFRAMES_BROWSER_PATH;else process.env.HYPERFRAMES_BROWSER_PATH=before});
  const calls=[];
  w.run=async (_job,file,args)=>{
    calls.push([file,args]);
    if(args.includes('install')){const pkg=join(w.runtime,'node_modules/hyperframes');await mkdir(pkg,{recursive:true});await writeFile(join(pkg,'package.json'),JSON.stringify({version:MEDIA_VERSIONS.hyperframes}))}
  };
  const job=await w.start('prepare'),result=await finished(w,job.id);
  assert.equal(result.state,'done');
  assert.ok(calls.some(([file])=>file==='ffmpeg'));assert.ok(calls.some(([file])=>file==='ffprobe'));
  assert.equal(calls.some(([,args])=>args.includes('ensure')),false);
  assert.equal((await w.environment()).ready,true);
  const stamp=JSON.parse(await readFile(join(w.runtime,'ready.json'),'utf8'));
  delete stamp.prerequisites;await writeFile(join(w.runtime,'ready.json'),JSON.stringify(stamp));
  assert.equal((await w.environment()).ready,false,'legacy ready stamps do not prove ffprobe availability');
});

test('runs cleanup prunes intermediates on success, evicts 6th render directory, and deletes failed/cancelled run dirs', async t => {
  const { store, workbench: w } = await fixture(t), p = await store.create(fields)
  const uploaded = await store.upload(p.id, p.revision, 'slide.png', png)
  await fakeRuntime(w, `const fs=require('node:fs');const b=Buffer.alloc(256);b.write('ftyp',4);fs.writeFileSync('final.mp4',b);`)
  const ids = []
  for (let i = 0; i < 6; i++) {
    const job = await w.start('render', uploaded.id, uploaded.revision)
    const end = await finished(w, job.id)
    assert.equal(end.state, 'done')
    ids.push(end.output)
  }
  const projectDir = await store.path(uploaded.id)
  // Latest kept render retains final.mp4 but removes duplicated public/assets and node_modules
  const latestDir = join(projectDir, 'runs', ids[5])
  assert.equal((await stat(join(latestDir, 'final.mp4'))).isFile(), true)
  await assert.rejects(stat(join(latestDir, 'public')), /ENOENT/)
  await assert.rejects(stat(join(latestDir, 'node_modules')), /ENOENT/)
  // Evicted oldest (1st of 6) render directory is removed from disk
  await assert.rejects(stat(join(projectDir, 'runs', ids[0])), /ENOENT/)
  // Failed render cleans up its temporary run directory
  await fakeRuntime(w, `process.exit(1)`)
  const failedJob = await w.start('render', uploaded.id, uploaded.revision)
  const failedEnd = await finished(w, failedJob.id)
  assert.equal(failedEnd.state, 'failed')
  await assert.rejects(stat(join(projectDir, 'runs', failedJob.id)), /ENOENT/)
})

test('corrupted project records and non-UUID folders do not block list() or create(), and list reports corruptedCount', async t => {
  const { store, workbench: w, root } = await fixture(t)
  const healthy = await store.create(fields)
  const broken = await store.create({ ...fields, title: '将损坏工程' })
  await writeFile(join(await store.path(broken.id), 'project.json'), '{broken')
  await mkdir(join(root, 'projects', '------------------------------------'), { recursive: true })
  const listed = await store.list()
  assert.deepEqual(listed.map(p => p.id), [healthy.id])
  const res = await request(w, { action: 'list' })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.value.projects.length, 1)
  assert.equal(body.value.corruptedCount, 1)
  const created = await store.create({ ...fields, title: '继续新建' })
  assert.equal((await store.list()).length, 2)
  assert.ok((await store.list()).some(p => p.id === created.id))
})

test('upload supports WebP/M4A magic bytes and rolls back orphan asset file if metadata write fails', async t => {
  const { store } = await fixture(t), p = await store.create(fields)
  const webp = Buffer.alloc(16); webp.write('RIFF', 0); webp.write('WEBP', 8)
  const m4a = Buffer.alloc(16); m4a.write('ftyp', 4)
  const withWebp = await store.upload(p.id, p.revision, 'cover.webp', webp)
  assert.match(withWebp.assets[0].file, /\.webp$/)
  const withM4a = await store.upload(p.id, withWebp.revision, 'bgm.m4a', m4a)
  assert.match(withM4a.assets[1].file, /\.m4a$/)
  const assetsDir = join(await store.path(p.id), 'assets')
  const before = (await readdir(assetsDir)).sort()
  const originalWrite = store.write
  store.write = async () => { throw new Error('disk full') }
  await assert.rejects(store.upload(p.id, withM4a.revision, 'orphan.png', png), /disk full/)
  store.write = originalWrite
  assert.deepEqual((await readdir(assetsDir)).sort(), before, 'failed upload metadata write must remove orphan file')
})

test('run() line-buffers chunked UTF-8 stdout, ignores trailing stderr in browserPath capture, and separates timeout from user cancel', async t => {
  const { root, workbench: w } = await fixture(t)
  const job = { controller: new AbortController(), view: { id: '00000000-0000-0000-0000-000000000001', kind: 'prepare', state: 'running', stage: '', lines: [] } }
  const out = await w.run(job, process.execPath, ['-e', "process.stdout.write('__DSH_BROWSER_PATH__=/a/');setTimeout(()=>{process.stdout.write('b/chrome\\n');process.stderr.write('DeprecationWarning: noisy stderr\\n');process.stdout.write(Buffer.from('中文日志\\n').subarray(0,4));setTimeout(()=>process.stdout.write(Buffer.from('中文日志\\n').subarray(4)),15)},15)"], root, {}, { captureStdout: true })
  assert.ok(out.split(/\r?\n/).includes('__DSH_BROWSER_PATH__=/a/b/chrome'))
  assert.ok(job.view.lines.includes('中文日志'), 'split UTF-8 chunks reconstruct cleanly')
  assert.equal(job.view.lines.some(l => l.includes('__DSH_BROWSER_PATH__=')), false)

  // Abort a running child only after its first line. Directory setup can exceed a fixed delay under load.
  w.logLine = (job, line) => { if (line === 'ready') job.controller.abort() }
  for (const [abortReason, code, message] of [['timeout', 'JOB_TIMEOUT', /超时/], ['user', 'JOB_CANCELLED', /取消/]]) {
    const runningJob = { controller: new AbortController(), abortReason, view: { id: '00000000-0000-0000-0000-000000000002', kind: 'render', state: 'running', stage: '', lines: [] } }
    const running = w.run(runningJob, process.execPath, ['-e', "console.log('ready');setTimeout(()=>{},5000)"], root)
    await assert.rejects(running, err => err.code === code && message.test(err.message))
  }
})

test('HyperFrames pages use system font fallback without unresolved local font families', async t => {
  const { store } = await fixture(t)
  const project = await store.create({ ...fields, title: '中文标题' })
  const sources = projectSources(project, 'hyperframes')
  for (const file of ['index.html', 'compositions/scene-0.html']) {
    assert.match(sources[file], /<html lang="zh">/)
    assert.match(sources[file], /body\{margin:0;font-family:system-ui,sans-serif\}/)
  }
})

test('tool output includes recent error logs on failure and output path on done; Remotion template adds CJK fallbacks & media loop', async t => {
  const { store } = await fixture(t), p = await store.create(fields)
  const src = projectSources(p, 'remotion')['src/index.jsx']
  assert.match(src, /PingFang SC/)
  assert.match(src, /Noto Sans CJK SC/)
  assert.match(src, /OffthreadVideo loop muted/)
  assert.match(src, /Audio loop src=/)
  assert.throws(() => projectSources({ ...p, template: 'slideshow', duration: 3, assets: [{ id: '1', kind: 'image', file: 'a.png', name: 'a.png', bytes: 1 }, { id: '2', kind: 'image', file: 'b.png', name: 'b.png', bytes: 1 }] }, 'remotion'), err => err.code === 'SLIDESHOW_DURATION')

  const tools = []
  installMediaWorkbench({ tools: { register(tool) { tools.push(tool); return () => {} } }, on() {}, inject() {} }, 'remotion')
  const renderTool = tools.find(tool => tool.name === 'remotion_render')
  const failText = renderTool.output.render({}, { id: 'job-1', state: 'failed', stage: '失败', lines: ['line-1', 'Error: boom'] })[0].text
  assert.match(failText, /Error: boom/)
  const doneText = renderTool.output.render({}, { id: 'job-2', projectId: 'proj-1', state: 'done', stage: '已完成', output: 'job-2' })[0].text
  assert.match(doneText, /成品编号：job-2/)
  assert.match(doneText, /final\.mp4/)
})

test('trash moves archived and active projects to OS Recycle Bin with confirmation, revision check, active-job lock, and junction safety', async t => {
  const trashed = []
  const trashPath = async targetPath => {
    trashed.push(targetPath)
    await rm(targetPath, { recursive: true, force: true })
    return { moved: true }
  }
  const { root, store, workbench: w } = await fixture(t, 'remotion', { trashPath })
  const p1 = await store.create(fields)
  const p2 = await store.create({ ...fields, title: '当前待清理工程' })
  await store.archive(p1.id, p1.revision)

  // Unconfirmed, wrong revision, and traversal IDs are rejected
  assert.equal((await request(w, { action: 'trash', id: p1.id, revision: p1.revision, archived: true })).status, 400)
  assert.equal((await request(w, { action: 'trash', id: p1.id, revision: p1.revision + 1, archived: true, confirmed: true })).status, 409)
  assert.equal((await request(w, { action: 'trash', id: '../../outside', revision: 1, archived: true, confirmed: true })).status, 400)
  assert.equal(trashed.length, 0)

  // Archived project trash succeeds and removes it from archives
  const archivedDir = await store.path(p1.id, true)
  const res1 = await request(w, { action: 'trash', id: p1.id, revision: p1.revision, archived: true, confirmed: true })
  assert.equal(res1.status, 200)
  assert.deepEqual(trashed, [archivedDir])
  assert.equal((await store.list(true)).length, 0)

  // Active project trash is blocked while a render is running, then succeeds once cancelled
  // Also verify any orphaned runs/<uuid>/node_modules junction is detached before trashing so shared runtime stays intact
  const runtimeMods = join(w.runtime, 'node_modules')
  await mkdir(runtimeMods, { recursive: true })
  await writeFile(join(runtimeMods, 'keep.txt'), 'runtime-must-survive')
  const orphanRun = join(await store.path(p2.id), 'runs', '11111111-1111-4111-8111-111111111111')
  await mkdir(orphanRun, { recursive: true })
  await symlink(runtimeMods, join(orphanRun, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')

  await fakeRuntime(w, `console.log('trash slot held');setInterval(()=>{},1000);`)
  const render = await w.start('render', p2.id, p2.revision)
  for (let i = 0; i < 100 && !w.job(render.id).lines.includes('trash slot held'); i++) await new Promise(r => setTimeout(r, 10))
  const blocked = await request(w, { action: 'trash', id: p2.id, revision: p2.revision, archived: false, confirmed: true })
  assert.equal(blocked.status, 409)
  w.cancel(render.id)
  await finished(w, render.id)

  const activeDir = await store.path(p2.id)
  const res2 = await request(w, { action: 'trash', id: p2.id, revision: p2.revision, archived: false, confirmed: true })
  assert.equal(res2.status, 200)
  assert.equal(trashed.at(-1), activeDir)
  assert.equal((await store.list(false)).length, 0)
  assert.equal(await readFile(join(runtimeMods, 'keep.txt'), 'utf8'), 'runtime-must-survive')
})

test('externally deleted project folders disappear on list without false corruption warnings and return 404 PROJECT_NOT_FOUND on stale open/trash', async t => {
  const { store, workbench: w } = await fixture(t, 'hyperframes')
  const kept = await store.create({ ...fields, title: '保留工程' })
  const gone = await store.create({ ...fields, title: '外部删除工程' })
  const goneDir = await store.path(gone.id)
  await rm(goneDir, { recursive: true, force: true })

  const staleGet = await request(w, { action: 'get', id: gone.id })
  assert.equal(staleGet.status, 404)
  assert.equal((await staleGet.json()).code, 'PROJECT_NOT_FOUND')

  const staleTrash = await request(w, { action: 'trash', id: gone.id, revision: gone.revision, archived: false, confirmed: true })
  assert.equal(staleTrash.status, 404)
  assert.equal((await staleTrash.json()).code, 'PROJECT_NOT_FOUND')

  const listed = await (await request(w, { action: 'list' })).json()
  assert.deepEqual(listed.value.projects.map(p => p.id), [kept.id])
  assert.equal(listed.value.corruptedCount, undefined)
})

test('trashArchived batches all archived projects in one call, requires confirmation, blocks during active render, and detaches junctions', async t => {
  const batches = []
  const trashPaths = async targetPaths => {
    batches.push([...targetPaths])
    for (const p of targetPaths) await rm(p, { recursive: true, force: true })
    return { moved: [...targetPaths], missing: [] }
  }
  const { store, workbench: w } = await fixture(t, 'remotion', { trashPaths })
  const a1 = await store.create({ ...fields, title: '归档工程一' })
  const a2 = await store.create({ ...fields, title: '归档工程二' })
  const active = await store.create({ ...fields, title: '活跃保留工程' })
  await store.archive(a1.id, a1.revision)
  await store.archive(a2.id, a2.revision)

  // Unconfirmed request rejected
  assert.equal((await request(w, { action: 'trashArchived' })).status, 400)
  assert.equal(batches.length, 0)

  // Attach an orphaned node_modules junction inside an archived run to ensure runtime survives
  const runtimeMods = join(w.runtime, 'node_modules')
  await mkdir(runtimeMods, { recursive: true })
  await writeFile(join(runtimeMods, 'keep.txt'), 'runtime-safe')
  const orphanRun = join(await store.path(a1.id, true), 'runs', '22222222-2222-4222-8222-222222222222')
  await mkdir(orphanRun, { recursive: true })
  await symlink(runtimeMods, join(orphanRun, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')

  // Blocked while an active render is running
  await fakeRuntime(w, `console.log('clear archived blocked');setInterval(()=>{},1000);`)
  const render = await w.start('render', active.id, active.revision)
  for (let i = 0; i < 100 && !w.job(render.id).lines.includes('clear archived blocked'); i++) await new Promise(r => setTimeout(r, 10))
  assert.equal((await request(w, { action: 'trashArchived', confirmed: true })).status, 409)
  w.cancel(render.id)
  await finished(w, render.id)

  const res = await request(w, { action: 'trashArchived', confirmed: true })
  assert.equal(res.status, 200)
  const payload = await res.json()
  assert.equal(payload.value.trashedCount, 2)
  assert.equal(batches.length, 1, 'all archived project folders must be batched into one movePathsToTrash call')
  assert.equal(batches[0].length, 2)
  assert.equal((await store.list(true)).length, 0)
  assert.deepEqual((await store.list(false)).map(p => p.id), [active.id])
  assert.equal(await readFile(join(runtimeMods, 'keep.txt'), 'utf8'), 'runtime-safe')
})

test('trashCorrupted exposes corruptedProjects in list, refuses healthy projects, and cleans damaged folders in one batch', async t => {
  const batches = []
  const trashPaths = async targetPaths => {
    batches.push([...targetPaths])
    for (const p of targetPaths) await rm(p, { recursive: true, force: true })
    return { moved: [...targetPaths], missing: [] }
  }
  const { store, workbench: w } = await fixture(t, 'hyperframes', { trashPaths })
  const healthy = await store.create({ ...fields, title: '完好工程' })
  const brokenActive = await store.create({ ...fields, title: '损坏活跃工程' })
  const brokenArchived = await store.create({ ...fields, title: '损坏归档工程' })
  await store.archive(brokenArchived.id, brokenArchived.revision)

  await writeFile(join(await store.path(brokenActive.id, false), 'project.json'), '{broken-json')
  await writeFile(join(await store.path(brokenArchived.id, true), 'project.json'), '{broken-archived')

  // list reports corruptedCount + corruptedProjects with archived flag
  const before = await (await request(w, { action: 'list' })).json()
  assert.equal(before.value.corruptedCount, 2)
  assert.equal(before.value.corruptedProjects.length, 2)
  assert.ok(before.value.corruptedProjects.some(c => c.id === brokenActive.id && c.archived === false))
  assert.ok(before.value.corruptedProjects.some(c => c.id === brokenArchived.id && c.archived === true))

  // Unconfirmed rejected; attempting to pass a healthy project ID is refused with PROJECT_NOT_CORRUPT
  assert.equal((await request(w, { action: 'trashCorrupted' })).status, 400)
  const refuseHealthy = await request(w, { action: 'trashCorrupted', confirmed: true, items: [{ id: healthy.id, archived: false }] })
  assert.equal(refuseHealthy.status, 400)
  assert.equal((await refuseHealthy.json()).code, 'PROJECT_NOT_CORRUPT')
  assert.equal(batches.length, 0)

  // Confirmed cleanup moves both corrupted folders in one batch and clears the warning
  const res = await request(w, { action: 'trashCorrupted', confirmed: true })
  assert.equal(res.status, 200)
  const payload = await res.json()
  assert.equal(payload.value.trashedCount, 2)
  assert.equal(batches.length, 1)
  assert.equal(batches[0].length, 2)

  const after = await (await request(w, { action: 'list' })).json()
  assert.equal(after.value.corruptedCount, undefined)
  assert.equal(after.value.corruptedProjects, undefined)
  assert.deepEqual(after.value.projects.map(p => p.id), [healthy.id])
})

async function localHyperframes(root) {
  const anchor = join(root, 'host/node_modules/dsh-hyperframes/lib/index.js')
  const pkg = join(root, 'host/node_modules/hyperframes')
  const manifest = join(pkg, 'package.json')
  const cli = join(pkg, 'bin/hyperframes.mjs')
  const gsap = join(pkg, 'dist/vendor/npm/gsap@' + MEDIA_VERSIONS.gsap + '/dist/gsap.min.js')
  await mkdir(dirname(cli), { recursive: true })
  await mkdir(dirname(gsap), { recursive: true })
  await writeFile(manifest, JSON.stringify({ name: 'hyperframes', version: MEDIA_VERSIONS.hyperframes }))
  await writeFile(cli, '/* local CLI */')
  await writeFile(gsap, '/* carried gsap */')
  return { anchor, pkg, manifest, cli, gsap }
}

test('only resolve a complete local HyperFrames installation at the pinned version', async t => {
  const { root } = await fixture(t, 'hyperframes')
  const { anchor, pkg, manifest, cli, gsap } = await localHyperframes(root)
  assert.equal(installedHyperframes(anchor), await realpath(pkg))
  await writeFile(manifest, JSON.stringify({ name: 'hyperframes', version: '0.0.1' }))
  assert.equal(installedHyperframes(anchor), null)
  await writeFile(manifest, JSON.stringify({ name: 'another-package', version: MEDIA_VERSIONS.hyperframes }))
  assert.equal(installedHyperframes(anchor), null)
  await writeFile(manifest, JSON.stringify({ name: 'hyperframes', version: MEDIA_VERSIONS.hyperframes }))
  await rm(cli)
  assert.equal(installedHyperframes(anchor), null)
  await writeFile(cli, '/* restored CLI */')
  await writeFile(gsap, '')
  assert.equal(installedHyperframes(anchor), null)
  await rm(gsap)
  assert.equal(installedHyperframes(anchor), null)
  await mkdir(gsap)
  assert.equal(installedHyperframes(anchor), null)
})

test('prepare and render with the installed CLI without exposing host modules in the project', async t => {
  const { root, store } = await fixture(t, 'hyperframes')
  const { anchor, pkg, gsap } = await localHyperframes(root)
  const installed = installedHyperframes(anchor)
  assert.equal(installed, await realpath(pkg))
  const w = new MediaWorkbench('hyperframes', root, { installed }); t.after(() => w.dispose())
  const browser = join(root, 'configured-browser.exe'); await writeFile(browser, 'fixture executable')
  const before = process.env.HYPERFRAMES_BROWSER_PATH; process.env.HYPERFRAMES_BROWSER_PATH = browser
  t.after(() => { if (before === undefined) delete process.env.HYPERFRAMES_BROWSER_PATH; else process.env.HYPERFRAMES_BROWSER_PATH = before })
  const calls = [], seen = {}
  w.run = async (_job, file, args, cwd) => {
    calls.push([file, args])
    if (args[1] === 'init') await mkdir(args[2], { recursive: true })
    if (args[1] === 'lint') {
      seen.gsap = await readFile(join(cwd, 'vendor/gsap.min.js'), 'utf8')
      seen.entries = await readdir(cwd)
    }
    if (args[3] === 'render') {
      seen.renderer = args[2]
      await writeFile(args[args.indexOf('--output') + 1], Buffer.concat([Buffer.from('0000ftyp'), Buffer.alloc(100)]))
    }
  }
  const job = await w.start('prepare'), result = await finished(w, job.id)
  assert.equal(result.state, 'done', JSON.stringify(result))
  assert.equal(calls.some(([, args]) => args.includes('install')), false, 'no npm install')
  assert.ok(calls.some(([, args]) => args[0] === join(installed, 'bin/hyperframes.mjs') && args[1] === '--version'), 'checks the installed CLI')
  const env = await w.environment()
  assert.deepEqual([env.ready, env.installed], [true, true])
  assert.deepEqual(await readdir(w.runtime), ['ready.json'])
  assert.deepEqual(calls.slice(0, 2).map(([file]) => file), ['ffmpeg', 'ffprobe'])
  const stamp = JSON.parse(await readFile(join(w.runtime, 'ready.json'), 'utf8'))
  await writeFile(join(w.runtime, 'ready.json'), JSON.stringify({ ...stamp, installed: false }))
  assert.equal((await w.environment()).ready, false, 'a different CLI requires a fresh environment check')
  await writeFile(join(w.runtime, 'ready.json'), JSON.stringify(stamp))
  const p = await store.create(fields), render = await w.start('render', p.id, p.revision), end = await finished(w, render.id)
  const init = calls.find(([, args]) => args[1] === 'init')
  assert.equal(end.state, 'done', JSON.stringify(end))
  assert.equal(init[1][0], join(installed, 'bin/hyperframes.mjs'))
  assert.equal(seen.renderer, init[1][0])
  assert.equal(seen.gsap, '/* carried gsap */')
  assert.equal(seen.entries.includes('node_modules'), false)
  assert.equal(await readFile(gsap, 'utf8'), seen.gsap, 'cleanup keeps the original installation intact')
})

test('archive confirmation is scoped to the displayed revisions, not the live archive', async t => {
  const batches = []
  const { store, workbench: w } = await fixture(t, 'remotion', { trashPaths: async paths => {
    batches.push([...paths])
    const { rename } = await import('node:fs/promises')
    for (const path of paths) await rename(path, path + '.mock-trash')
    return { moved: [...paths], missing: [] }
  } })
  async function archive(title) {
    const { id, revision, updated } = await store.create({ ...fields, title })
    await store.archive(id, revision)
    return { id, revision, updated }
  }
  const one = await archive('one')
  const two = await archive('two')
  const action = 'trashArchiveSelection'
  const commit = items => request(w, { action, confirmed: true, items })
  assert.equal((await request(w, { action, items: [one] })).status, 400)
  for (const bad of [undefined, [], null, [null], [one, one], [{ ...one, revision: '1' }], Array(101).fill(one)]) {
    assert.equal((await commit(bad)).status, 400)
  }
  assert.equal((await commit([one, { ...two, revision: two.revision + 1 }])).status, 409)
  assert.equal((await commit([one, { ...two, updated: '2024-01-01T00:00:00Z' }])).status, 409)
  await store.archive(two.id, two.revision, true)
  assert.equal((await commit([one, two])).status, 409)
  assert.equal(batches.length, 0, 'no partial moves on stale confirmation')
  const later = await archive('newer')
  const expectedPath = await store.path(one.id, true)
  const result = await commit([one])
  assert.equal(result.status, 200)
  assert.deepEqual((await result.json()).value.ids, [one.id])
  assert.deepEqual(batches, [[expectedPath]])
  assert.equal((await store.get(later.id, true)).title, 'newer')
})
