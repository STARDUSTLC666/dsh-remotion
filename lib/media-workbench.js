import { checkMediaOrigin, DownloadChecks, finishRejectedPost, readMediaUpload } from './media-transfer.js';
import { randomUUID } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdir, readFile, readdir, rename, writeFile, stat, lstat, symlink, copyFile, open, unlink, realpath, rm } from 'node:fs/promises';
import { cpus } from 'node:os';
import { basename, dirname, join, toNamespacedPath } from 'node:path';
import { createServer } from 'node:net';
import { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import lockfile from 'proper-lockfile';
import { zip, strToU8 } from 'fflate';
import { MediaStore, mediaId, MediaConflict } from './media-store.js';
import { MediaError, MEDIA_VERSIONS, MEDIA_TEMPLATES, projectSources } from './media-templates.js';
import { resolveNpmCli } from './npm-cli.js';
import { cleanMediaLog } from './media-log.js';
import { inspectRender, readBoundedJson, waitForPreview } from './media-runtime.js';
function abortError(reason) {
    if (reason === 'timeout')
        return new MediaError('任务执行超时，已自动停止；工程已保留。', 'JOB_TIMEOUT');
    if (reason === 'startup-timeout')
        return new MediaError('官方预览启动超时（90 秒），请查看运行记录后重试。', 'PREVIEW_TIMEOUT');
    if (reason === 'lock-lost')
        return new MediaError('运行锁失效，任务已安全停止；工程已保留。', 'LOCK_LOST');
    return new MediaError('操作已取消。', 'JOB_CANCELLED');
}
const mime = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'video/mp4' };
const PRECOMPRESSED_ASSET_RE = /\.(?:png|jpg|webp|mp3|m4a|mp4)$/i;
const BROWSER_PATH_MARKER = '__DSH_BROWSER_PATH__=';
const clean = cleanMediaLog;
const errorMessage = (e) => clean(e instanceof Error ? e.message : String(e));
function installedChromePaths() {
    if (process.platform === 'darwin')
        return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
    if (process.platform !== 'win32')
        return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
    return [join(process.env.ProgramFiles || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'), join(process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)', 'Google/Chrome/Application/chrome.exe'), ...(process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe')] : [])];
}
function remotionConcurrency() {
    const configured = Number(process.env.DSH_REMOTION_CONCURRENCY);
    if (Number.isInteger(configured) && configured >= 1 && configured <= 16)
        return configured;
    return Math.min(4, Math.max(1, Math.floor(cpus().length / 2)));
}
function zipAsync(files) {
    return new Promise((resolve, reject) => {
        zip(files, (error, data) => { if (error)
            reject(error);
        else
            resolve(data); });
    });
}
function childEnv(root) {
    const result = {};
    for (const [key, value] of Object.entries(process.env))
        if (/^(path|pathext|systemroot|windir|userprofile|home|appdata|localappdata|https?_proxy|all_proxy|no_proxy|comspec|programfiles|programfiles\(x86\)|hyperframes_browser_path|hyperframes_chrome_sandbox|remotion_browser_executable|puppeteer_download_base_url)$/i.test(key))
            result[key] = value;
    return { ...result, ELECTRON_RUN_AS_NODE: '1', DSH_DESKTOP_NODE_EXECUTABLE: process.execPath, HOME: join(root, 'user-home'), USERPROFILE: join(root, 'user-home'), APPDATA: join(root, 'user-home', 'AppData/Roaming'), LOCALAPPDATA: join(root, 'user-home', 'AppData/Local'), CI: '1', NO_COLOR: '1', BROWSER: 'none', TEMP: join(root, 'tmp'), TMP: join(root, 'tmp'), TMPDIR: join(root, 'tmp'), npm_config_userconfig: join(root, 'local.npmrc'), npm_config_cache: join(root, 'npm-cache'), PUPPETEER_CACHE_DIR: join(root, 'browser'), HYPERFRAMES_NO_UPDATE_CHECK: '1', HYPERFRAMES_SKIP_SKILLS: '1', HYPERFRAMES_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1', HYPERFRAMES_EXTRACT_CACHE_DIR: join(root, 'frames') };
}
async function freePort() {
    return new Promise((resolve, reject) => { const server = createServer(); server.once('error', reject); server.listen(0, '127.0.0.1', () => { const address = server.address(); const port = typeof address === 'object' && address ? address.port : 0; server.close(() => resolve(port)); }); });
}
/** Restrict all servers in our renderer child to loopback using Node's public API. */
const LOOPBACK = `const net=require('node:net');const listen=net.Server.prototype.listen;net.Server.prototype.listen=function(...args){if(args[0]&&typeof args[0]==='object'&&'port'in args[0])args[0]={...args[0],host:'127.0.0.1'};else if(typeof args[0]==='number'){if(typeof args[1]==='string')args[1]='127.0.0.1';else args.splice(1,0,'127.0.0.1')}return listen.apply(this,args)};\n`;
const HYPERFRAMES_CLI = 'bin/hyperframes.mjs';
const CARRIED_GSAP = 'dist/vendor/npm/gsap@' + MEDIA_VERSIONS.gsap + '/dist/gsap.min.js';
/** Resolve from the plugin, never from the currently open video project. */
export function installedHyperframes(from = import.meta.url) {
    try {
        const path = createRequire(from).resolve('hyperframes/package.json');
        const pkg = JSON.parse(readFileSync(path, 'utf8'));
        if (pkg.name !== 'hyperframes' || pkg.version !== MEDIA_VERSIONS.hyperframes)
            return null;
        const dir = dirname(path);
        for (const file of [HYPERFRAMES_CLI, CARRIED_GSAP]) {
            const info = statSync(join(dir, file));
            if (!info.isFile() || !info.size)
                return null;
        }
        return dir;
    }
    catch {
        return null;
    }
}
export class MediaWorkbench {
    engine;
    store;
    route;
    runtime;
    jobs = new Map();
    starting = false;
    disposed = false;
    /** Optional preinstalled HyperFrames package, including its pinned copy of GSAP. */
    installed;
    constructor(engine, root, options) {
        this.engine = engine;
        this.store = new MediaStore(engine, root, options);
        this.route = '/api/dsh-' + engine + '/workbench';
        this.runtime = join(this.store.root, 'runtime');
        this.installed = engine === 'hyperframes' ? options?.installed ?? null : null;
    }
    packageDir() {
        return this.installed ?? join(this.runtime, 'node_modules', this.engine === 'hyperframes' ? 'hyperframes' : '@remotion/cli');
    }
    explicitBrowserEnv() {
        return (this.engine === 'hyperframes' ? process.env.HYPERFRAMES_BROWSER_PATH : process.env.REMOTION_BROWSER_EXECUTABLE)?.trim() || '';
    }
    setStage(job, stageCode, stage) {
        job.view.stageCode = stageCode;
        job.view.stage = stage;
    }
    async safeRemoveRunDir(projectDir, runId) {
        try {
            const target = join(projectDir, 'runs', mediaId(runId));
            if ((await lstat(dirname(target))).isSymbolicLink())
                return;
            const info = await lstat(target).catch(() => null);
            if (!info || info.isSymbolicLink())
                return;
            await this.store.checkPath(target);
            await rm(target, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
        }
        catch { /* best-effort cleanup of owned run directories */ }
    }
    async pruneRunWorkdir(runDir) {
        // A fresh UUID directory belongs exclusively to this renderer invocation.
        // CLI versions may add their own caches and frame directories.
        try {
            if ((await lstat(dirname(runDir))).isSymbolicLink() || (await lstat(runDir)).isSymbolicLink())
                return;
            await this.store.checkPath(runDir);
            const files = await readdir(runDir);
            for (const name of files) {
                if (name !== 'final.mp4')
                    await rm(join(runDir, name), { recursive: true, force: true, maxRetries: 3, retryDelay: 40 }).catch(() => { });
            }
        }
        catch { /* failure to prune must not invalidate a committed output */ }
    }
    async browserFile(value) {
        if (typeof value !== 'string' || !value.trim())
            throw new MediaError('请重新准备渲染环境，浏览器路径尚未验证。', 'BROWSER_UNVERIFIED');
        const file = await realpath(value.trim()), normalize = (p) => process.platform === 'win32' ? p.toLowerCase() : p;
        const known = await Promise.all(installedChromePaths().map(p => realpath(p).catch(() => '')));
        const configured = this.explicitBrowserEnv();
        const explicit = configured ? await realpath(configured).catch(() => '') : '';
        if (!known.some(p => normalize(p) === normalize(file)) && (!explicit || normalize(explicit) !== normalize(file)))
            await this.store.checkPath(file);
        if (!(await stat(file)).isFile())
            throw new MediaError('浏览器文件不存在，请重新准备环境。', 'BROWSER_MISSING');
        return file;
    }
    async environment() {
        const version = MEDIA_VERSIONS[this.engine];
        let ready = false;
        try {
            const pkg = JSON.parse(await readFile(join(this.packageDir(), 'package.json'), 'utf8'));
            const stamp = JSON.parse(await readFile(join(this.runtime, 'ready.json'), 'utf8'));
            const file = await this.browserFile(stamp.browserPath);
            const explicit = this.explicitBrowserEnv();
            const configured = explicit ? await realpath(explicit).catch(() => '') : '';
            ready = !!stamp.installed === !!this.installed && pkg.version === version && stamp.version === version && (this.engine !== 'hyperframes' || (stamp.prerequisites === 2 && (process.platform !== 'win32' || /^chrome-headless-shell\.exe$/i.test(basename(file)) || configured === file)));
        }
        catch { }
        return { ready, version, node: process.version, installed: !!this.installed, hint: this.engine === 'hyperframes' ? (this.installed ? '已找到匹配版本的官方 CLI 和 GSAP，无需重复下载。' : '首次下载官方 CLI；') + 'Windows 使用官方专用渲染浏览器，其他系统优先复用 Chrome。还需 PATH 中的 FFmpeg 和 FFprobe。可用 HYPERFRAMES_BROWSER_PATH 指定已有浏览器；下载代理沿用系统设置；浏览器下载受限时可先手动安装。' : '首次下载官方 CLI 与官方专用渲染浏览器（chrome-headless-shell）。可用 REMOTION_BROWSER_EXECUTABLE 指定本机浏览器。Remotion 使用官方许可证：https://www.remotion.dev/license' };
    }
    job(id) { const job = this.jobs.get(mediaId(id)); if (!job)
        throw new MediaError('任务不存在或 DSH 已重启。工程仍保留，请检查成品后重新操作。', 'JOB_NOT_FOUND'); return structuredClone(job.view); }
    logLine(job, rawLine, truncated = false) {
        const line = clean(rawLine, truncated);
        if (!line)
            return;
        const normalize = (value) => value.replace(/^[◓◑◒◐]\s*/, '').replace(/[. ]+$/, '');
        if (normalize(line) === normalize(job.view.lines.at(-1) || ''))
            return;
        job.view.lines.push(line);
        if (job.view.lines.length > 40)
            job.view.lines.shift();
    }
    log(job, text) {
        for (const line of text.split(/[\r\n]+/).filter(Boolean))
            this.logLine(job, line);
    }
    stopChild(job) {
        const child = job.child;
        if (!child?.pid)
            return;
        const alive = () => child.exitCode === null && child.signalCode === null;
        if (process.platform === 'win32') {
            if (alive())
                execFile(join(process.env.SystemRoot || 'C:/Windows', 'System32/taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, error => { if (error && alive())
                    child.kill('SIGKILL'); });
        }
        else {
            // A CLI can exit while its workers still own the output pipes. The
            // detached process group remains live until those workers have stopped.
            try {
                process.kill(-child.pid, 'SIGKILL');
            }
            catch {
                if (alive())
                    child.kill('SIGKILL');
            }
        }
    }
    async run(job, file, args, cwd, environment = {}, options = {}) {
        job.controller.signal.throwIfAborted();
        await mkdir(join(this.store.root, 'tmp'), { recursive: true });
        await mkdir(join(this.store.root, 'user-home/AppData/Roaming'), { recursive: true });
        await mkdir(join(this.store.root, 'user-home/AppData/Local'), { recursive: true });
        job.controller.signal.throwIfAborted();
        return new Promise((resolve, reject) => {
            const child = spawn(file, args, { cwd, env: { ...childEnv(this.store.root), ...environment }, windowsHide: true, shell: false, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
            job.child = child;
            const abort = () => this.stopChild(job);
            job.controller.signal.addEventListener('abort', abort, { once: true });
            const capturedStdout = [];
            let capturedChars = 0;
            let outputError;
            const outputLimit = () => {
                if (outputError)
                    return;
                outputError = new MediaError('官方命令的协议输出超过捕获上限，任务已停止；工程已保留。', 'CLI_OUTPUT_LIMIT');
                this.stopChild(job);
            };
            const attachStream = (stream, isStdout) => {
                if (!stream)
                    return () => { };
                const decoder = new StringDecoder('utf8');
                const capture = isStdout && options.captureStdout;
                const diagnosticLimit = 4 * 1024;
                let pending = '';
                let truncated = false;
                let skipLF = false;
                const append = (text) => {
                    if (!text)
                        return;
                    if (capture) {
                        const size = capturedChars + (capturedStdout.length ? 1 : 0) + pending.length + text.length;
                        if (size > 256 * 1024) {
                            pending = '';
                            outputLimit();
                            return;
                        }
                        pending += text;
                    }
                    else if (!truncated) {
                        const remaining = diagnosticLimit - pending.length;
                        pending += text.slice(0, remaining);
                        if (text.length > remaining)
                            truncated = true;
                    }
                };
                const emit = () => {
                    if (outputError)
                        return;
                    if (capture) {
                        capturedChars += pending.length + (capturedStdout.length ? 1 : 0);
                        if (capturedChars > 256 * 1024) {
                            pending = '';
                            outputLimit();
                            return;
                        }
                        capturedStdout.push(pending);
                    }
                    if (!pending.startsWith(BROWSER_PATH_MARKER)) {
                        this.logLine(job, pending.slice(0, diagnosticLimit), truncated || pending.length > diagnosticLimit);
                    }
                    pending = '';
                    truncated = false;
                };
                const consume = (text) => {
                    if (!text || outputError)
                        return;
                    let start = skipLF && text.startsWith('\n') ? 1 : 0;
                    skipLF = false;
                    const endings = /\r\n|\n|\r/g;
                    endings.lastIndex = start;
                    let match;
                    while ((match = endings.exec(text))) {
                        append(text.slice(start, match.index));
                        emit();
                        if (outputError)
                            return;
                        start = endings.lastIndex;
                        skipLF = match[0] === '\r' && start === text.length;
                    }
                    append(text.slice(start));
                };
                stream.on('data', (chunk) => consume(typeof chunk === 'string' ? chunk : decoder.write(chunk)));
                return () => {
                    consume(decoder.end());
                    if (pending || truncated)
                        emit();
                };
            };
            const flushStdout = attachStream(child.stdout, true);
            const flushStderr = attachStream(child.stderr, false);
            const finish = () => {
                flushStdout();
                flushStderr();
                job.controller.signal.removeEventListener('abort', abort);
                if (job.child === child)
                    job.child = undefined;
            };
            let childError;
            child.once('error', e => { childError = e; });
            child.once('close', code => {
                finish();
                if (childError) {
                    reject(childError);
                    return;
                }
                if (outputError) {
                    reject(outputError);
                    return;
                }
                if (job.controller.signal.aborted) {
                    reject(abortError(job.abortReason));
                }
                else if (code !== 0) {
                    const useful = job.view.lines.filter(line => /^(?:\w*Error:|npm error)|\b(?:ENOENT|EACCES|ECONNRESET)\b|Unknown flag|Failed to |DevTools remote debugging/.test(line));
                    reject(new MediaError(`官方 ${this.engine} 命令未完成（退出码 ${code}）。\n` + (useful.length ? useful.slice(0, 3) : job.view.lines.slice(-5)).join('\n'), 'CLI_FAILED'));
                }
                else
                    resolve(capturedStdout.join('\n'));
            });
        });
    }
    cli() { return join(this.packageDir(), this.engine === 'hyperframes' ? HYPERFRAMES_CLI : 'remotion-cli.js'); }
    async start(kind, id, revision) {
        if (this.disposed)
            throw new MediaError('插件已卸载，请重新加载。', 'PLUGIN_DISPOSED');
        // All three commands hold the same cross-process workbench-slot lock.
        if (this.starting || [...this.jobs.values()].some(j => j.view.state === 'running'))
            throw new MediaError('已有同类任务运行或工作台正忙，请先停止预览或等待当前任务完成。', 'JOB_CONFLICT', 409);
        // Reserve before asynchronous checks so competing requests cannot both start.
        this.starting = true;
        try {
            if (kind !== 'prepare' && !(await this.environment()).ready)
                throw new MediaError('请先点击“准备渲染环境”并等待检查完成。', 'ENV_NOT_READY');
            const snapshot = kind === 'prepare' ? undefined : await this.store.snapshot(mediaId(id), revision);
            if (snapshot)
                projectSources(snapshot.project, this.engine);
            if (this.disposed)
                throw new MediaError('插件已卸载，请重新加载。', 'PLUGIN_DISPOSED');
            const job = {
                view: {
                    id: randomUUID(),
                    kind,
                    projectId: snapshot?.project.id,
                    revision: snapshot?.project.revision,
                    state: 'running',
                    stage: kind === 'prepare' ? '准备渲染环境' : '准备修订快照',
                    stageCode: kind === 'prepare' ? 'init' : 'snapshot',
                    lines: [],
                },
                controller: new AbortController(),
            };
            if (this.jobs.size >= 30) {
                const old = [...this.jobs.values()].find(j => j.view.state !== 'running');
                if (old)
                    this.jobs.delete(old.view.id);
                else
                    throw new MediaError('运行任务过多。', 'JOB_LIMIT');
            }
            this.jobs.set(job.view.id, job);
            void this.execute(job, snapshot);
            return structuredClone(job.view);
        }
        finally {
            this.starting = false;
        }
    }
    async execute(job, snapshot) {
        let unlock;
        let projectDir;
        let runDir;
        let finalState = 'failed';
        let finalStageCode = 'failed';
        let finalStage = '任务未完成';
        const signal = job.controller.signal;
        const timeout = setTimeout(() => { job.abortReason ??= 'timeout'; job.controller.abort(); }, job.view.kind === 'preview' ? 30 * 60000 : 20 * 60000);
        timeout.unref();
        try {
            await this.store.init();
            await mkdir(this.runtime, { recursive: true });
            signal.throwIfAborted();
            await this.store.checkPath(this.runtime);
            const slot = join(this.store.root, 'workbench-slot');
            await mkdir(slot, { recursive: true });
            unlock = await lockfile.lock(slot, { retries: 0, stale: 30000, update: 10000, onCompromised: () => { job.abortReason ??= 'lock-lost'; job.controller.abort(); } });
            signal.throwIfAborted();
            if (job.view.kind === 'prepare') {
                const stamp = join(this.runtime, 'ready.json');
                await unlink(stamp).catch(e => { if (e.code !== 'ENOENT')
                    throw e; });
                if (this.engine === 'hyperframes') {
                    this.setStage(job, 'ffmpeg', '检查 FFmpeg');
                    await this.run(job, 'ffmpeg', ['-version'], this.runtime);
                    this.setStage(job, 'ffprobe', '检查 FFprobe');
                    await this.run(job, 'ffprobe', ['-version'], this.runtime);
                }
                if (!this.installed) {
                    const dependencies = this.engine === 'hyperframes' ? { hyperframes: MEDIA_VERSIONS.hyperframes, gsap: MEDIA_VERSIONS.gsap } : { '@remotion/cli': MEDIA_VERSIONS.remotion, remotion: MEDIA_VERSIONS.remotion, react: '18.3.1', 'react-dom': '18.3.1' };
                    await writeFile(join(this.runtime, 'package.json'), JSON.stringify({ private: true, dependencies }));
                    this.setStage(job, 'install', '下载官方依赖');
                    await this.run(job, process.execPath, [resolveNpmCli(), 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org'], this.runtime);
                }
                this.setStage(job, 'verify-cli', '检查官方环境');
                await this.run(job, process.execPath, [this.cli(), ...(this.engine === 'hyperframes' ? ['--version'] : ['versions'])], this.runtime);
                this.setStage(job, 'browser', '检查或下载 Chrome');
                let resolvedBrowser = '';
                if (this.engine === 'hyperframes') {
                    const configured = this.explicitBrowserEnv();
                    if (configured) {
                        // An explicit operator path is validated before use, never downloaded over.
                        resolvedBrowser = await this.browserFile(configured);
                        this.logLine(job, resolvedBrowser);
                    }
                    else {
                        let available = '';
                        try {
                            const out = (await this.run(job, process.execPath, [this.cli(), 'browser', 'path'], this.runtime, {}, { captureStdout: true })) ?? '';
                            const candidate = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean).at(-1) || job.view.lines.at(-1)?.trim() || '';
                            available = await this.browserFile(candidate);
                        }
                        catch (error) {
                            job.controller.signal.throwIfAborted();
                            if (error instanceof MediaError && error.code === 'CLI_OUTPUT_LIMIT')
                                throw error;
                        }
                        if (!available || (process.platform === 'win32' && !/^chrome-headless-shell\.exe$/i.test(basename(available)))) {
                            this.setStage(job, 'browser-download', '下载专用渲染浏览器；可取消后设置 HYPERFRAMES_BROWSER_PATH 使用本机浏览器');
                            await this.run(job, process.execPath, [this.cli(), 'browser', 'ensure'], this.runtime);
                            const out = (await this.run(job, process.execPath, [this.cli(), 'browser', 'path'], this.runtime, {}, { captureStdout: true })) ?? '';
                            resolvedBrowser = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean).at(-1) || job.view.lines.at(-1)?.trim() || '';
                        }
                        else
                            resolvedBrowser = available;
                    }
                }
                else {
                    const configured = this.explicitBrowserEnv();
                    if (configured) {
                        resolvedBrowser = await this.browserFile(configured);
                        this.logLine(job, resolvedBrowser);
                    }
                    else {
                        const out = (await this.run(job, process.execPath, ['-e', "require('@remotion/renderer').ensureBrowser({logLevel:'error',browserExecutable:null}).then(v=>console.log('" + BROWSER_PATH_MARKER + "'+require('node:fs').realpathSync(v.path))).catch(e=>{console.error(e.message);process.exitCode=1})"], this.runtime, {}, { captureStdout: true })) ?? '';
                        const markerLine = out.split(/\r?\n/).find(line => line.startsWith(BROWSER_PATH_MARKER));
                        resolvedBrowser = markerLine ? markerLine.slice(BROWSER_PATH_MARKER.length).trim() : (job.view.lines.at(-1)?.trim() || '');
                    }
                }
                const browserPath = await this.browserFile(resolvedBrowser);
                signal.throwIfAborted();
                const temp = join(this.runtime, job.view.id + '.tmp');
                try {
                    await writeFile(temp, JSON.stringify({ version: MEDIA_VERSIONS[this.engine], browserPath, ...(this.engine === 'hyperframes' ? { prerequisites: 2, installed: !!this.installed } : {}) }), { flag: 'wx', mode: 0o600 });
                    signal.throwIfAborted();
                    await rename(temp, stamp);
                }
                finally {
                    await unlink(temp).catch(() => { });
                }
            }
            else if (snapshot) {
                // A second instance may have invalidated the stamp after start().
                if (!(await this.environment()).ready)
                    throw new MediaError('渲染环境已变化，请重新准备。', 'ENV_NOT_READY');
                signal.throwIfAborted();
                const p = snapshot.project;
                projectDir = await this.store.path(p.id);
                const dir = join(projectDir, 'runs', job.view.id);
                runDir = dir;
                await mkdir(dirname(dir), { recursive: true });
                if ((await lstat(dirname(dir))).isSymbolicLink())
                    throw new MediaError('运行目录不能是符号链接。', 'STORAGE_UNSAFE');
                await this.store.checkPath(dirname(dir));
                if (this.engine === 'hyperframes')
                    await this.run(job, process.execPath, [this.cli(), 'init', dir, '--example', 'blank', '--non-interactive', '--skip-transcribe'], dirname(dir));
                await mkdir(join(dir, 'public/assets'), { recursive: true });
                for (const [file, bytes] of snapshot.assets)
                    await writeFile(join(dir, 'public/assets', file), bytes, { flag: 'wx', signal });
                for (const [file, content] of Object.entries(projectSources(snapshot.project, this.engine))) {
                    await mkdir(dirname(join(dir, file)), { recursive: true });
                    await writeFile(join(dir, file), content, { signal });
                }
                if (this.engine === 'hyperframes')
                    await writeFile(join(dir, 'meta.json'), JSON.stringify({ id: job.view.id, name: p.title, createdAt: p.updated }));
                await writeFile(join(dir, 'loopback.cjs'), LOOPBACK);
                // A shared host installation can contain unrelated plugins. Use the CLI by
                // absolute path and copy GSAP without linking that whole tree into a preview.
                if (!this.installed)
                    await symlink(join(this.runtime, 'node_modules'), join(dir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
                if (this.engine === 'hyperframes') {
                    const gsap = this.installed ? join(this.installed, CARRIED_GSAP) : join(this.runtime, 'node_modules/gsap/dist/gsap.min.js');
                    await mkdir(join(dir, 'vendor'), { recursive: true });
                    await copyFile(gsap, join(dir, 'vendor/gsap.min.js'));
                }
                if (job.view.kind === 'preview') {
                    const port = await freePort(), url = `http://127.0.0.1:${port}/`;
                    this.setStage(job, 'preview-start', '启动官方预览');
                    const args = this.engine === 'hyperframes' ? ['preview', '.', '--port', String(port), '--no-open', '--foreground'] : ['studio', 'src/index.jsx', '--port', String(port), '--no-open', '--ipv4', '--disable-ask-ai'];
                    const exited = new AbortController();
                    const running = this.run(job, process.execPath, ['--require', join(dir, 'loopback.cjs'), this.cli(), ...args], dir).finally(() => { exited.abort(); });
                    // Poll the actual server; a chosen port or spawned process is not readiness.
                    const poll = async () => {
                        const ready = await waitForPreview(url, AbortSignal.any([signal, exited.signal]), () => exited.signal.aborted);
                        if (ready && !signal.aborted && !exited.signal.aborted) {
                            job.view.url = this.engine === 'hyperframes' ? url + '#project/' + job.view.id : url;
                            this.setStage(job, 'preview-ready', '官方预览已就绪');
                        }
                        else if (!exited.signal.aborted && !signal.aborted) {
                            job.abortReason ??= 'startup-timeout';
                            job.controller.abort();
                        }
                    };
                    // Poll cancellation can settle before the server drops its handles.
                    // Never release the run directory or slot until both have settled.
                    const [server] = await Promise.allSettled([running, poll()]);
                    if (server.status === 'rejected')
                        throw server.reason;
                    signal.throwIfAborted();
                    if (!job.view.url)
                        throw new MediaError('官方预览在就绪前退出，请查看运行记录后重试。', 'PREVIEW_EXITED');
                }
                else {
                    if (this.engine === 'hyperframes') {
                        this.setStage(job, 'lint', '检查合成');
                        await this.run(job, process.execPath, [this.cli(), 'lint', '.', '--json'], dir);
                    }
                    this.setStage(job, 'render', '渲染 MP4');
                    const output = join(dir, 'final.mp4');
                    const browserFile = await this.browserFile(JSON.parse(await readFile(join(this.runtime, 'ready.json'), 'utf8')).browserPath);
                    const browserPath = browserFile.length >= 240 ? toNamespacedPath(browserFile) : browserFile;
                    const chromeMode = /^chrome-headless-shell(?:\.exe)?$/i.test(basename(browserFile)) ? 'headless-shell' : 'chrome-for-testing';
                    const args = this.engine === 'hyperframes'
                        ? ['render', '.', '--output', output, '--fps', '24', '--quality', 'draft', '--workers', '1', '--strict', '--no-best-effort', '--no-browser-gpu']
                        : ['render', 'src/index.jsx', 'ManagedVideo', output, '--codec', 'h264', '--concurrency', String(remotionConcurrency()), '--browser-executable', browserPath, '--chrome-mode', chromeMode];
                    await this.run(job, process.execPath, ['--require', join(dir, 'loopback.cjs'), this.cli(), ...args], dir, this.engine === 'hyperframes' ? { HYPERFRAMES_BROWSER_PATH: browserPath } : {});
                    await this.store.checkPath(output);
                    const { bytes, sha256 } = await inspectRender(output, signal);
                    signal.throwIfAborted();
                    let evictedIds = [];
                    await this.store.edit(p.id, undefined, current => {
                        // Cancellation may have arrived while waiting for the project lock.
                        signal.throwIfAborted();
                        const next = [{ id: job.view.id, revision: p.revision, bytes, sha256, created: new Date().toISOString() }, ...current.renders];
                        const kept = new Set(next.slice(0, 5).map(r => r.id));
                        evictedIds = next.slice(5).map(r => r.id).filter(id => !kept.has(id));
                        current.renders = next.slice(0, 5);
                    }, false);
                    job.view.output = job.view.id;
                    await this.pruneRunWorkdir(dir);
                    for (const oldId of evictedIds)
                        await this.safeRemoveRunDir(projectDir, oldId);
                }
            }
            // Once the receipt/stamp has committed, cancellation during cleanup
            // must not contradict the persisted result.
            finalState = 'done';
            finalStageCode = 'done';
            finalStage = '已完成';
        }
        catch (e) {
            const message = signal.aborted ? abortError(job.abortReason).message
                : e?.code === 'ELOCKED' ? '另一个 DSH 实例正在运行本插件任务，请等待完成或在那个实例中停止任务。' : errorMessage(e);
            const isUserCancel = job.controller.signal.aborted && (job.abortReason === 'user' || job.abortReason === 'dispose' || !job.abortReason);
            finalState = isUserCancel ? 'cancelled' : 'failed';
            finalStageCode = isUserCancel ? 'cancelled' : (job.abortReason || 'failed');
            finalStage = isUserCancel
                ? '已取消；工程已保留'
                : /^官方 .*命令未完成/.test(message)
                    ? '官方任务未完成，请展开运行记录后重试。工程已保留。'
                    : /spawn ffprobe ENOENT/.test(message)
                        ? '未找到 FFprobe。请安装包含 FFmpeg 和 FFprobe 的完整工具包并加入 PATH，重启 DSH 后重新准备环境。工程已保留。'
                        : /spawn ffmpeg ENOENT/.test(message)
                            ? '未找到 FFmpeg，请安装并加入 PATH，重启 DSH 后重试。工程已保留。'
                            : message;
            this.log(job, message);
        }
        finally {
            clearTimeout(timeout);
            job.view.url = undefined;
            if (runDir && projectDir && (job.view.kind === 'preview' || !job.view.output)) {
                await this.safeRemoveRunDir(projectDir, job.view.id);
            }
            if (unlock)
                await unlock().catch(() => { });
            this.setStage(job, finalStageCode, finalStage);
            job.view.state = finalState;
        }
    }
    cancel(id) {
        const job = this.jobs.get(mediaId(id));
        if (!job)
            throw new MediaError('任务不存在。', 'JOB_NOT_FOUND');
        if (job.view.state === 'running' && !job.view.output) {
            job.abortReason ??= 'user';
            job.controller.abort();
        }
        return structuredClone(job.view);
    }
    dispose() {
        this.disposed = true;
        for (const job of this.jobs.values()) {
            if (job.view.state === 'running' && !job.view.output) {
                job.abortReason ??= 'dispose';
                job.controller.abort();
            }
        }
    }
    downloads = new DownloadChecks();
    async fetch(request) {
        try {
            checkMediaOrigin(request);
            request.signal.throwIfAborted();
            const url = new URL(request.url);
            if (request.method === 'GET') {
                const id = mediaId(url.searchParams.get('id')), p = await this.store.get(id), kind = url.searchParams.get('kind');
                if (kind === 'source') {
                    const revision = url.searchParams.get('revision');
                    if (revision !== null && revision !== String(p.revision))
                        throw new MediaConflict('工程已更新，请刷新后重新下载。');
                    const snapshot = await this.store.snapshot(id, p.revision), files = {};
                    for (const [file, content] of Object.entries(projectSources(snapshot.project, this.engine)))
                        files[file] = [strToU8(content), { level: 6 }];
                    for (const [file, bytes] of snapshot.assets)
                        files['public/assets/' + file] = [bytes, { level: PRECOMPRESSED_ASSET_RE.test(file) ? 0 : 1 }];
                    const bytes = await zipAsync(files);
                    return new Response(bytes, { headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${this.engine}-${id}.zip"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
                }
                let file, type, expected;
                if (kind === 'asset') {
                    const a = p.assets.find(a => a.id === mediaId(url.searchParams.get('asset')));
                    if (!a)
                        throw new MediaError('素材不存在。', 'ASSET_NOT_FOUND');
                    expected = a;
                    file = join(await this.store.path(id), 'assets', a.file);
                    type = mime[a.file.split('.').at(-1) || ''] || 'application/octet-stream';
                }
                else if (kind === 'mp4') {
                    const r = p.renders.find(r => r.id === mediaId(url.searchParams.get('render')));
                    if (!r)
                        throw new MediaError('成品不存在。', 'RENDER_NOT_FOUND');
                    expected = r;
                    file = join(await this.store.path(id), 'runs', r.id, 'final.mp4');
                    type = mime.mp4;
                }
                else
                    throw new MediaError('下载类型无效。', 'DOWNLOAD_INVALID');
                await this.store.checkPath(file);
                const handle = await open(file, 'r');
                let streaming = false;
                try {
                    const info = await handle.stat(), size = info.size;
                    if (!info.isFile())
                        throw new MediaError('下载目标不是普通文件。', 'DOWNLOAD_INVALID');
                    if (size > 200 * 1024 * 1024)
                        throw new MediaError('成品过大，请从本地工程目录取回。', 'OUTPUT_TOO_LARGE');
                    const range = request.headers.get('range'), headers = { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'accept-ranges': 'bytes' };
                    if (url.searchParams.get('download') === '1')
                        headers['content-disposition'] = `attachment; filename="${this.engine}-${id}.${kind === 'mp4' ? 'mp4' : file.split('.').at(-1)}"`;
                    let start = 0, end = size - 1;
                    if (range) {
                        const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
                        const invalid = () => new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` } });
                        if (!match || (!match[1] && !match[2]) || !size)
                            return invalid();
                        const first = Number(match[1]), last = Number(match[2]);
                        if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last))
                            return invalid();
                        if (!match[1]) {
                            if (!last)
                                return invalid();
                            start = Math.max(0, size - last);
                        }
                        else {
                            start = first;
                            if (match[2])
                                end = Math.min(last, end);
                        }
                        if (start > end || start >= size)
                            return invalid();
                        headers['content-range'] = `bytes ${start}-${end}/${size}`;
                    }
                    headers['content-length'] = String(size ? end - start + 1 : 0);
                    await this.downloads.check(handle, expected, request.signal);
                    if (!size)
                        return new Response(null, { headers });
                    // The stream owns the handle and closes it on completion, abort or cancel.
                    const body = Readable.toWeb(handle.createReadStream({ start, end, highWaterMark: 64 * 1024, signal: request.signal }), { strategy: { highWaterMark: 64 * 1024, size: chunk => chunk.byteLength } });
                    const response = new Response(body, { status: range ? 206 : 200, headers });
                    streaming = true;
                    return response;
                }
                finally {
                    if (!streaming)
                        await handle.close();
                }
            }
            if (request.method !== 'POST')
                return new Response(null, { status: 405 });
            let value;
            if (url.pathname.endsWith('/upload')) {
                const id = mediaId(request.headers.get('x-project-id'));
                const raw = request.headers.get('x-project-revision') || '';
                if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw)))
                    throw new MediaError('工程版本无效，请刷新后重试。', 'BAD_REQUEST');
                let fileName = '';
                try {
                    fileName = decodeURIComponent(request.headers.get('x-file-name') || '');
                }
                catch {
                    throw new MediaError('文件名编码无效。', 'ASSET_FORMAT');
                }
                const bytes = await readMediaUpload(request);
                request.signal.throwIfAborted();
                value = await this.store.upload(id, Number(raw), fileName, bytes);
            }
            else {
                if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json')
                    throw new MediaError('请求格式无效。', 'BAD_REQUEST');
                const v = await readBoundedJson(request);
                switch (v.action) {
                    case 'list': {
                        const [active, archived] = await Promise.all([this.store.listWithWarnings(false), this.store.listWithWarnings(true)]);
                        const corruptedProjects = [
                            ...active.corrupted.map(item => ({ ...item, archived: false })),
                            ...archived.corrupted.map(item => ({ ...item, archived: true })),
                        ];
                        const corruptedCount = corruptedProjects.length;
                        value = {
                            projects: active.projects,
                            archivedProjects: archived.projects,
                            ...(corruptedCount ? { corruptedCount, corruptedProjects } : {}),
                            templates: MEDIA_TEMPLATES,
                            environment: await this.environment(),
                            jobs: [...this.jobs.values()].map(j => structuredClone(j.view)),
                        };
                        break;
                    }
                    case 'create':
                        value = await this.store.create(v.fields);
                        break;
                    case 'get':
                        value = await this.store.get(mediaId(v.id));
                        break;
                    case 'update':
                        value = await this.store.update(mediaId(v.id), v.revision, v.fields);
                        break;
                    case 'removeAsset':
                        value = await this.store.removeAsset(mediaId(v.id), v.revision, mediaId(v.asset));
                        break;
                    case 'reorderImages':
                        value = await this.store.reorderImages(mediaId(v.id), v.revision, v.imageIds);
                        break;
                    case 'archive':
                    case 'restore': {
                        if (v.confirmed !== true)
                            throw new MediaError('请明确确认归档或恢复。', 'CONFIRM_REQUIRED');
                        // The same slot covers jobs from another DSH process, so a project
                        // cannot move while its render or preview still writes into it.
                        const slot = join(this.store.root, 'workbench-slot');
                        await this.store.init();
                        await mkdir(slot, { recursive: true });
                        const unlock = await lockfile.lock(slot, { retries: 0, stale: 30000, update: 10000 }).catch(error => {
                            if (error.code === 'ELOCKED')
                                throw new MediaConflict('已有预览或渲染正在运行，请先关闭预览或取消渲染，再归档或恢复工程。');
                            throw error;
                        });
                        try {
                            value = await this.store.archive(mediaId(v.id), v.revision, v.action === 'restore');
                        }
                        finally {
                            await unlock();
                        }
                        break;
                    }
                    case 'trash': {
                        if (v.confirmed !== true)
                            throw new MediaError('请明确确认移入系统回收站。', 'CONFIRM_REQUIRED');
                        const id = mediaId(v.id);
                        const archived = v.archived !== false;
                        if ([...this.jobs.values()].some(j => j.view.state === 'running' && (j.view.kind === 'prepare' || j.view.projectId === id))) {
                            throw new MediaConflict('已有预览或渲染正在运行，请先关闭预览或取消渲染，再移入系统回收站。');
                        }
                        const slot = join(this.store.root, 'workbench-slot');
                        await this.store.init();
                        await mkdir(slot, { recursive: true });
                        const unlock = await lockfile.lock(slot, { retries: 0, stale: 30000, update: 10000 }).catch(error => {
                            if (error.code === 'ELOCKED')
                                throw new MediaConflict('已有预览或渲染正在运行，请先关闭预览或取消渲染，再移入系统回收站。');
                            throw error;
                        });
                        try {
                            value = await this.store.trash(id, v.revision, archived);
                        }
                        finally {
                            await unlock();
                        }
                        break;
                    }
                    // A distinct action prevents an older server from interpreting a selection as clear-all.
                    case 'trashArchiveSelection':
                    case 'trashArchived': {
                        if (v.action === 'trashArchiveSelection' && !Array.isArray(v.items)) {
                            throw new MediaError('请先选择已归档工程。', 'BAD_REQUEST');
                        }
                        if (v.confirmed !== true)
                            throw new MediaError('请明确确认清空已归档工程。', 'CONFIRM_REQUIRED');
                        if ([...this.jobs.values()].some(j => j.view.state === 'running')) {
                            throw new MediaConflict('已有预览或渲染正在运行，请先关闭预览或取消渲染，再清空已归档工程。');
                        }
                        const slot = join(this.store.root, 'workbench-slot');
                        await this.store.init();
                        await mkdir(slot, { recursive: true });
                        const unlock = await lockfile.lock(slot, { retries: 0, stale: 30000, update: 10000 }).catch(error => {
                            if (error.code === 'ELOCKED')
                                throw new MediaConflict('已有预览或渲染正在运行，请先关闭预览或取消渲染，再清空已归档工程。');
                            throw error;
                        });
                        try {
                            value = await this.store.trashArchived(v.items);
                        }
                        finally {
                            await unlock();
                        }
                        break;
                    }
                    case 'trashCorrupted': {
                        if (v.confirmed !== true)
                            throw new MediaError('请明确确认清理损坏工程目录。', 'CONFIRM_REQUIRED');
                        if (v.items !== undefined && !Array.isArray(v.items))
                            throw new MediaError('损坏工程列表格式无效。', 'BAD_REQUEST');
                        if ([...this.jobs.values()].some(j => j.view.state === 'running')) {
                            throw new MediaConflict('已有预览或渲染正在运行，请先关闭预览或取消渲染，再清理损坏工程目录。');
                        }
                        const slot = join(this.store.root, 'workbench-slot');
                        await this.store.init();
                        await mkdir(slot, { recursive: true });
                        const unlock = await lockfile.lock(slot, { retries: 0, stale: 30000, update: 10000 }).catch(error => {
                            if (error.code === 'ELOCKED')
                                throw new MediaConflict('已有预览或渲染正在运行，请先关闭预览或取消渲染，再清理损坏工程目录。');
                            throw error;
                        });
                        try {
                            value = await this.store.trashCorrupted(v.items);
                        }
                        finally {
                            await unlock();
                        }
                        break;
                    }
                    case 'prepare':
                        value = await this.start('prepare');
                        break;
                    case 'preview':
                    case 'render':
                        value = await this.start(v.action, mediaId(v.id), v.revision);
                        break;
                    case 'job':
                        value = this.job(mediaId(v.job));
                        break;
                    case 'cancel':
                        value = this.cancel(mediaId(v.job));
                        break;
                    default: throw new MediaError('操作无效。', 'BAD_ACTION');
                }
            }
            return Response.json({ ok: true, value }, { headers: { 'cache-control': 'no-store' } });
        }
        catch (e) {
            await finishRejectedPost(request);
            const status = e instanceof MediaConflict ? 409 : (e instanceof MediaError ? e.status : 400);
            const code = e instanceof MediaError ? e.code : undefined;
            return Response.json({ ok: false, message: errorMessage(e), ...(code ? { code } : {}) }, { status, headers: { 'cache-control': 'no-store' } });
        }
    }
}
export function installMediaWorkbench(ctx, engine) {
    const workbench = new MediaWorkbench(engine, undefined, engine === 'hyperframes' ? { installed: installedHyperframes() } : undefined);
    const disposers = [() => workbench.dispose()];
    let cleaned = false;
    const cleanup = () => {
        if (cleaned)
            return;
        cleaned = true;
        for (const fn of disposers.splice(0).reverse()) {
            try {
                fn();
            }
            catch { }
        }
    };
    try {
        ctx.inject?.(['connection'], (host) => {
            if (cleaned)
                return;
            const routes = [];
            let routesCleaned = false;
            const cleanupRoutes = () => {
                if (routesCleaned)
                    return;
                routesCleaned = true;
                for (const fn of routes.splice(0).reverse()) {
                    try {
                        fn();
                    }
                    catch { }
                }
            };
            disposers.push(cleanupRoutes);
            try {
                // DSH fixes the body mode per path. A streaming GET would construct an invalid Fetch Request.
                for (const [suffix, method, requestBody] of [['', 'GET', 'buffered'], ['/actions', 'POST', 'streaming'], ['/upload', 'POST', 'streaming']]) {
                    const dispose = host.connection?.fetch?.register({ path: workbench.route + suffix, methods: [method], requestBody, fetch: (request) => workbench.fetch(request) });
                    if (typeof dispose === 'function')
                        routes.push(dispose);
                }
                host.effect?.(() => cleanupRoutes);
            }
            catch (error) {
                cleanup();
                throw error;
            }
        });
        for (const action of ['project', 'render']) {
            const dispose = ctx.tools?.register({
                name: engine + '_' + action,
                description: action === 'project' ? '创建或读取本插件受管理视频工程，列出模板与环境。不会自动安装依赖或渲染。' : '准备官方渲染环境、启动预览/MP4任务、查询进度或取消。工程保存在 DSH 本地数据目录。准备环境时会按需下载依赖。',
                parameters: { type: 'object', properties: { action: { type: 'string', enum: action === 'project' ? ['list', 'create', 'get', 'update'] : ['prepare', 'preview', 'render', 'job', 'cancel'] }, id: { type: 'string' }, revision: { type: 'number' }, job: { type: 'string' }, fields: { type: 'object', properties: { template: { type: 'string', enum: ['title', 'product', 'slideshow'] }, title: { type: 'string' }, body: { type: 'string' }, format: { type: 'string', enum: ['landscape', 'portrait', 'square'] }, duration: { type: 'number' } }, required: ['template', 'title', 'body', 'format', 'duration'] } }, required: ['action'] },
                output: {
                    schema: { type: 'object', additionalProperties: true },
                    render(_args, value) {
                        const lines = [engine === 'hyperframes' ? 'HyperFrames 视频工作台' : 'Remotion 视频工作台'];
                        if (Array.isArray(value.projects)) {
                            lines.push('已保存工程：' + value.projects.length);
                            for (const project of value.projects)
                                lines.push('- ' + project.title + '（版本 ' + project.revision + '；项目编号：' + project.id + '）');
                            if (value.corruptedCount)
                                lines.push('注意：发现 ' + value.corruptedCount + ' 个损坏工程目录（原文件已保留，未影响其他工程）。');
                            lines.push(value.environment?.ready ? '渲染环境已就绪。' : '首次预览或导出前，请显式准备渲染环境。');
                        }
                        else if (value.title)
                            lines.push('工程：' + value.title + '（版本 ' + value.revision + '）', '项目编号：' + value.id);
                        else if (value.state) {
                            lines.push('任务状态：' + value.state, '任务编号：' + value.id, value.stage || '');
                            if (value.projectId)
                                lines.push('项目编号：' + value.projectId);
                            if (value.state === 'running')
                                lines.push('可用 action: job 查询，或 action: cancel 取消；job 参数使用上述任务编号。');
                            if (value.url)
                                lines.push('预览：' + value.url);
                            if (value.state === 'done' && value.output) {
                                lines.push('成品编号：' + value.output);
                                if (value.projectId)
                                    lines.push('成品路径：' + join(workbench.store.root, 'projects', value.projectId, 'runs', value.output, 'final.mp4'));
                            }
                            if (value.state === 'failed' && Array.isArray(value.lines) && value.lines.length) {
                                lines.push('最近日志：\n' + value.lines.slice(-5).join('\n'));
                            }
                            if (value.message)
                                lines.push(value.message);
                        }
                        return [{ type: 'text', text: lines.filter(Boolean).join('\n') }];
                    },
                },
                async execute(args) {
                    const allowed = action === 'project' ? ['list', 'create', 'get', 'update'] : ['prepare', 'preview', 'render', 'job', 'cancel'];
                    if (!allowed.includes(args.action))
                        throw new Error('操作无效。');
                    const response = await workbench.fetch(new Request('http://dsh.internal' + workbench.route + '/actions', { method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-media': '1' }, body: JSON.stringify(args) }));
                    const result = await response.json();
                    if (!result.ok)
                        throw new Error(result.message);
                    return result.value;
                },
            });
            if (typeof dispose === 'function')
                disposers.push(dispose);
        }
        ctx.effect?.(() => cleanup);
        ctx.on?.('dispose', cleanup);
    }
    catch (error) {
        cleanup();
        throw error;
    }
    return workbench;
}
