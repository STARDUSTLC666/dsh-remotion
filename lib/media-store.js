import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, readdir, open, lstat, unlink, realpath, rmdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve, relative, isAbsolute, extname, sep, dirname } from 'node:path';
import lockfile from 'proper-lockfile';
import { MediaError, validateFields } from './media-templates.js';
import { movePathsToTrash } from './trash.js';
const MEDIA_ID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const ASSET_EXT_RE = '(?:png|jpg|webp|mp3|wav|m4a|mp4)';
const validTime = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const validHash = (v) => v === undefined || typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const missing = (error) => error?.code === 'ENOENT';
const unsafe = () => new MediaError('项目文件或目录不能使用符号链接或目录联接。', 'STORAGE_UNSAFE');
const corrupt = () => new MediaError('工程记录损坏，原文件已保留。', 'PROJECT_CORRUPT');
const changed = () => new MediaError('素材已改变或丢失，请重新上传并检查。', 'ASSET_CHANGED');
const lock = async (path) => lockfile.lock(path, { retries: { retries: 8, minTimeout: 30, maxTimeout: 60 } }).catch(error => {
    if (error.code === 'ELOCKED')
        throw new MediaConflict('另一窗口正在修改工程，请稍后重试。');
    throw error;
});
export function mediaId(value) {
    if (typeof value !== 'string' || !MEDIA_ID_RE.test(value))
        throw new MediaError('项目或任务编号无效。', 'ID_INVALID');
    return value;
}
export class MediaConflict extends MediaError {
    constructor(message) { super(message, 'CONFLICT', 409); }
}
export class MediaStore {
    root;
    customTrashPath;
    customTrashPaths;
    constructor(engine, root, options) {
        this.root = resolve(root ?? join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'data', 'dsh-' + engine));
        this.customTrashPath = options?.trashPath;
        this.customTrashPaths = options?.trashPaths;
    }
    async trashDirs(dirs) {
        if (!dirs.length)
            return;
        if (this.customTrashPath && !this.customTrashPaths) {
            for (const dir of dirs) {
                await this.customTrashPath(dir);
                await this.verifyMoved(dir);
            }
        }
        else {
            await (this.customTrashPaths ?? movePathsToTrash)(dirs);
            for (const dir of dirs)
                await this.verifyMoved(dir);
        }
    }
    async verifyMoved(dir) {
        try {
            await lstat(dir);
        }
        catch (error) {
            if (missing(error))
                return;
            throw error;
        }
        throw new MediaConflict('工程仍在原位置，请检查后重试。');
    }
    async detachRunJunctions(dir) {
        const runsDir = join(dir, 'runs');
        try {
            await this.checkPath(runsDir);
        }
        catch (error) {
            if (missing(error))
                return;
            throw error;
        }
        for (const runId of await readdir(runsDir)) {
            if (!MEDIA_ID_RE.test(runId))
                continue;
            const run = join(runsDir, runId);
            if (!(await lstat(run)).isDirectory())
                throw unsafe();
            const link = join(run, 'node_modules');
            try {
                if ((await lstat(link)).isSymbolicLink())
                    await unlink(link);
            }
            catch (error) {
                if (!missing(error))
                    throw error;
            }
        }
    }
    async init() {
        const dir = join(this.root, 'projects');
        await mkdir(dir, { recursive: true, mode: 0o700 });
        if (!(await lstat(dir)).isDirectory())
            throw unsafe();
    }
    async path(id, archived = false) {
        await this.init();
        const dir = join(this.root, archived ? 'archives' : 'projects', mediaId(id));
        let info;
        try {
            info = await lstat(dir);
        }
        catch (error) {
            if (error?.code === 'ENOENT') {
                throw new MediaError('工程不存在或原目录已被移除，列表已自动同步。', 'PROJECT_NOT_FOUND', 404);
            }
            throw error;
        }
        if (!info.isDirectory())
            throw unsafe();
        await this.checkPath(dir);
        return dir;
    }
    async checkPath(path) {
        // macOS /var and Windows short paths can name the same data root as
        // realpath(root). The renderer passes a canonical executable path, while
        // projects use the configured spelling. Do not allow redirects below it.
        const base = await realpath(this.root);
        const outside = (rel) => rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel);
        let rel = relative(this.root, path);
        if (outside(rel))
            rel = relative(base, path);
        if (outside(rel) || relative(resolve(base, rel), await realpath(path)) !== '')
            throw unsafe();
    }
    parseRecord(id, raw) {
        let p;
        try {
            p = JSON.parse(raw);
            validateFields(p);
        }
        catch {
            throw corrupt();
        }
        if (p.id !== id || !Number.isSafeInteger(p.revision) || p.revision < 1 || !validTime(p.updated)
            || !Array.isArray(p.assets) || p.assets.length > 12 || !Array.isArray(p.renders))
            throw corrupt();
        const assets = new Set(), renders = new Set();
        for (const a of p.assets) {
            if (!a || typeof a.id !== 'string' || !MEDIA_ID_RE.test(a.id) || assets.has(a.id)
                || typeof a.name !== 'string' || typeof a.file !== 'string' || !new RegExp('^' + a.id + '\\.' + ASSET_EXT_RE + '$').test(a.file)
                || a.kind !== (/\.(png|jpg|webp)$/.test(a.file) ? 'image' : a.file.endsWith('.mp4') ? 'video' : 'audio')
                || !Number.isSafeInteger(a.bytes) || a.bytes < 0 || a.bytes > 20 * 1024 * 1024 || !validHash(a.sha256))
                throw corrupt();
            assets.add(a.id);
        }
        for (const r of p.renders) {
            if (!r || typeof r.id !== 'string' || !MEDIA_ID_RE.test(r.id) || renders.has(r.id)
                || !Number.isSafeInteger(r.revision) || r.revision < 1 || r.revision > p.revision || !validTime(r.created)
                || !Number.isSafeInteger(r.bytes) || r.bytes < 0 || !validHash(r.sha256))
                throw corrupt();
            renders.add(r.id);
        }
        return p;
    }
    async readRecord(dir) {
        const file = join(dir, 'project.json');
        try {
            const info = await lstat(file);
            if (!info.isFile())
                throw unsafe();
            if (info.size > 65536)
                throw corrupt();
            return await readFile(file, 'utf8');
        }
        catch (error) {
            if (missing(error))
                throw new MediaError('工程不存在或原文件已被移除，列表已自动同步。', 'PROJECT_NOT_FOUND', 404);
            throw error;
        }
    }
    async get(id, archived = false) {
        return this.parseRecord(id, await this.readRecord(await this.path(id, archived)));
    }
    async listWithWarnings(archived = false) {
        await this.init();
        const folder = join(this.root, archived ? 'archives' : 'projects');
        try {
            await this.checkPath(folder);
        }
        catch (error) {
            if (archived && missing(error))
                return { projects: [], corrupted: [] };
            throw error;
        }
        const entries = await readdir(folder);
        const ids = entries.filter(id => MEDIA_ID_RE.test(id));
        const projects = [];
        const corrupted = [];
        const batchSize = 6;
        for (let i = 0; i < ids.length; i += batchSize) {
            const batch = ids.slice(i, i + batchSize);
            const settled = await Promise.allSettled(batch.map(id => this.get(id, archived)));
            for (let j = 0; j < settled.length; j++) {
                const outcome = settled[j];
                if (outcome.status === 'fulfilled')
                    projects.push(outcome.value);
                else {
                    const reasonCode = outcome.reason?.code;
                    if (reasonCode === 'PROJECT_CORRUPT' || reasonCode === 'STORAGE_UNSAFE') {
                        corrupted.push({ id: batch[j], detail: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason) });
                    }
                    else if (reasonCode !== 'ENOENT' && reasonCode !== 'PROJECT_NOT_FOUND')
                        throw outcome.reason;
                }
            }
        }
        projects.sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated));
        return { projects, corrupted };
    }
    async list(archived = false) {
        return (await this.listWithWarnings(archived)).projects;
    }
    /** Move a complete managed project without deleting sources, assets or renders. */
    async archive(id, revision, restore = false) {
        await this.init();
        const unlock = await lock(join(this.root, 'projects'));
        let release;
        try {
            const source = await this.path(id, restore);
            release = await lock(source);
            const p = await this.get(id, restore);
            if (revision !== p.revision)
                throw new MediaConflict('工程已更新，请重新读取后再归档或恢复。');
            if (restore && (await this.list()).length >= 30)
                throw new MediaConflict('当前项目已达 30 个，请先归档其他项目再恢复。');
            const folder = join(this.root, restore ? 'projects' : 'archives');
            await mkdir(folder, { recursive: true });
            await this.checkPath(folder);
            const target = join(folder, mediaId(id));
            if (await lstat(target).then(() => true, error => { if (error.code === 'ENOENT')
                return false; throw error; }))
                throw new MediaError('目标已有同编号工程，已保留两份文件，请先备份检查。', 'PROJECT_EXISTS');
            await rename(source, target);
            return p;
        }
        finally {
            try {
                await release?.();
            }
            finally {
                await unlock();
            }
        }
    }
    /** Move a managed project directory (active or archived) into the OS Recycle Bin / Trash. */
    async trash(id, revision, archived = true) {
        await this.init();
        const unlock = await lock(join(this.root, 'projects'));
        let release;
        try {
            const source = await this.path(id, archived);
            release = await lock(source);
            const p = await this.get(id, archived);
            if (revision !== p.revision)
                throw new MediaConflict('工程已更新，请重新读取后再移入回收站。');
            // Detach any leftover run node_modules symlink/junction before trashing so shared runtime files are never touched.
            await this.detachRunJunctions(source);
            // proper-lockfile creates a sibling .lock directory, so keep it held
            // through the OS call to prevent a writer racing the confirmed revision.
            await this.trashDirs([source]);
            return p;
        }
        finally {
            if (release)
                await release().catch(() => { });
            await unlock();
        }
    }
    /** An explicit selection is checked as a unit while archive/restore are locked.
     * Omitted only for the original, unfiltered trashArchived request. */
    async trashArchived(expected) {
        await this.init();
        const unlock = await lock(join(this.root, 'projects'));
        try {
            const { projects: archives } = await this.listWithWarnings(true);
            let projects = archives;
            if (expected !== undefined) {
                if (!Array.isArray(expected) || !expected.length || expected.length > 100) {
                    throw new MediaError('请确认 1 至 100 个归档工程。', 'BAD_REQUEST');
                }
                const byId = new Map(archives.map(p => [p.id, p]));
                const seen = new Set();
                projects = Array.from(expected, item => {
                    if (!item || typeof item !== 'object' || Array.isArray(item) || seen.has(item.id)
                        || !Number.isSafeInteger(item.revision) || item.revision < 1 || !validTime(item.updated)) {
                        throw new MediaError('归档工程清单无效，请重新选择。', 'BAD_REQUEST');
                    }
                    const id = mediaId(item.id);
                    seen.add(id);
                    const project = byId.get(id);
                    if (!project || project.revision !== item.revision || project.updated !== item.updated) {
                        throw new MediaError('归档清单已变化，本次未移动任何工程。请重新核对后再试。', 'ARCHIVE_CHANGED', 409);
                    }
                    return project;
                });
            }
            if (projects.length === 0)
                return { trashedCount: 0, ids: [] };
            const dirs = [];
            const ids = [];
            for (const p of projects) {
                const source = await this.path(p.id, true);
                // Archive and restore both hold the global projects lock. Active
                // editors cannot write archives, so only active projects need a second lock.
                await this.detachRunJunctions(source);
                dirs.push(source);
                ids.push(p.id);
            }
            await this.trashDirs(dirs);
            return { trashedCount: ids.length, ids };
        }
        finally {
            await unlock();
        }
    }
    /** Move verified corrupted project directories into the OS Recycle Bin / Trash; refuses healthy projects and symlinks. */
    async trashCorrupted(items) {
        await this.init();
        const unlock = await lock(join(this.root, 'projects'));
        const releases = [];
        try {
            const candidates = [];
            const seen = new Set();
            const addCandidate = (id, archived) => {
                const validId = mediaId(id);
                const key = (archived ? 'a:' : 'p:') + validId;
                if (seen.has(key))
                    return;
                seen.add(key);
                candidates.push({ id: validId, archived });
            };
            if (items !== undefined) {
                if (!Array.isArray(items) || items.length > 100)
                    throw new MediaError('损坏工程列表格式无效。', 'BAD_REQUEST');
                for (const item of items) {
                    if (!item || typeof item !== 'object')
                        throw new MediaError('损坏工程项格式无效。', 'BAD_REQUEST');
                    addCandidate(item.id, Boolean(item.archived));
                }
            }
            else {
                const [active, archived] = await Promise.all([this.listWithWarnings(false), this.listWithWarnings(true)]);
                for (const c of active.corrupted)
                    addCandidate(c.id, false);
                for (const c of archived.corrupted)
                    addCandidate(c.id, true);
            }
            const dirs = [];
            const ids = [];
            for (const candidate of candidates) {
                const dir = join(this.root, candidate.archived ? 'archives' : 'projects', candidate.id);
                let info;
                try {
                    info = await lstat(dir);
                }
                catch (error) {
                    if (error?.code === 'ENOENT')
                        continue;
                    throw error;
                }
                if (info.isSymbolicLink())
                    throw unsafe();
                if (!info.isDirectory())
                    throw new MediaError('清理目标必须是损坏工程目录。', 'STORAGE_UNSAFE');
                await this.checkPath(dir);
                if (!candidate.archived)
                    releases.push(await lock(dir));
                let isCorrupt = false;
                try {
                    await this.get(candidate.id, candidate.archived);
                }
                catch (error) {
                    const code = error?.code;
                    if (code === 'ENOENT' || code === 'PROJECT_NOT_FOUND')
                        continue;
                    if (code !== 'PROJECT_CORRUPT')
                        throw error;
                    isCorrupt = true;
                }
                if (!isCorrupt)
                    throw new MediaError('该工程当前完好，拒绝作为损坏目录清理。', 'PROJECT_NOT_CORRUPT');
                dirs.push(dir);
                ids.push(candidate.id);
            }
            if (dirs.length === 0)
                return { trashedCount: 0, ids: [] };
            for (const dir of dirs)
                await this.detachRunJunctions(dir);
            await this.trashDirs(dirs);
            return { trashedCount: ids.length, ids };
        }
        finally {
            await Promise.allSettled(releases.map(release => release()));
            await unlock();
        }
    }
    async write(p, previous) {
        const dir = await this.path(p.id), temp = join(dir, randomUUID() + '.tmp');
        const raw = JSON.stringify(p, null, 2);
        if (Buffer.byteLength(raw) > 65536)
            throw new MediaError('保存后工程记录超过限制，原文件已保留。', 'PROJECT_TOO_LARGE');
        this.parseRecord(p.id, raw);
        try {
            await writeFile(temp, raw, { flag: 'wx', mode: 0o600, flush: true });
            if (previous !== undefined && await this.readRecord(dir) !== previous)
                throw new MediaConflict('工程文件已被其他程序修改，原文件已保留。');
            await rename(temp, join(dir, 'project.json'));
        }
        finally {
            await unlink(temp).catch(() => { });
        }
    }
    async create(value) {
        await this.init();
        const unlock = await lock(join(this.root, 'projects'));
        try {
            if ((await this.list()).length >= 30)
                throw new MediaError('工作台最多保存 30 个当前项目，请先归档现有工程。', 'PROJECT_LIMIT');
            const p = { ...validateFields(value), id: randomUUID(), revision: 1, updated: new Date().toISOString(), assets: [], renders: [] };
            const dir = join(this.root, 'projects', p.id);
            await mkdir(dir, { mode: 0o700 });
            try {
                await this.write(p);
                return p;
            }
            catch (error) {
                // Remove only this empty newly created directory. Preserve any written data.
                await rmdir(dir).catch(() => { });
                throw error;
            }
        }
        finally {
            await unlock();
        }
    }
    async edit(id, revision, fn, bump = true) {
        return this.change(id, revision, fn, bump);
    }
    async change(id, revision, fn, bump, cleanup) {
        const dir = await this.path(id);
        const unlock = await lock(dir);
        let committed = false;
        try {
            const previous = await this.readRecord(await this.path(id));
            const p = this.parseRecord(id, previous);
            // Render jobs append history without bumping the content revision.
            if ((bump || revision !== undefined) && revision !== p.revision)
                throw new MediaConflict('工程已在另一窗口更新。你的输入仍保留，请重新打开最新版本后比较。');
            const prior = p.revision;
            const content = () => JSON.stringify({ ...p, renders: undefined });
            const original = !bump && content();
            await fn(p);
            if (p.id !== id || p.revision !== prior && (bump || revision === undefined || p.revision !== prior + 1))
                throw corrupt();
            if (bump)
                p.revision++;
            else if (p.revision === prior) {
                if (content() !== original)
                    throw new MediaConflict('修改工程内容需要更新修订号。');
                if (JSON.stringify(p) === JSON.stringify(JSON.parse(previous)))
                    return p;
            }
            p.updated = new Date().toISOString();
            await this.write(p, previous);
            committed = true;
            return p;
        }
        finally {
            // A rollback cannot race archive or remove a successfully committed upload
            // if releasing the lock fails.
            try {
                await cleanup?.(committed);
            }
            finally {
                await unlock();
            }
        }
    }
    async update(id, revision, value) { return this.edit(id, revision, p => { Object.assign(p, validateFields(value)); }); }
    /** Reorder existing images atomically; audio/video slots and uploaded bytes stay intact. */
    async reorderImages(id, revision, order) {
        if (!Number.isInteger(revision) || Number(revision) < 1)
            throw new MediaError('调整图片顺序需要当前工程修订号。', 'REORDER_REVISION_REQUIRED');
        return this.edit(id, revision, p => {
            const images = p.assets.filter(a => a.kind === 'image'), byId = new Map(images.map(a => [a.id, a]));
            if (!Array.isArray(order) || order.length !== images.length || new Set(order).size !== images.length || order.some(id => typeof id !== 'string' || !byId.has(id)))
                throw new MediaError('图片顺序必须包含当前项目的全部图片，且每张只出现一次。', 'REORDER_INVALID');
            if (images.every((asset, index) => asset.id === order[index]))
                return;
            let index = 0;
            p.assets = p.assets.map(asset => asset.kind === 'image' ? byId.get(order[index++]) : asset);
            p.revision++;
        }, false);
    }
    async assetBytes(id, asset) {
        if (!new RegExp('^' + mediaId(asset.id) + '\\.' + ASSET_EXT_RE + '$').test(asset.file))
            throw unsafe();
        const file = join(await this.path(id), 'assets', asset.file);
        try {
            await this.checkPath(file);
            if (!(await lstat(file)).isFile())
                throw unsafe();
            const handle = await open(file, 'r');
            try {
                const info = await handle.stat();
                if (!info.isFile() || info.size !== asset.bytes || info.size > 20 * 1024 * 1024)
                    throw changed();
                const bytes = await handle.readFile();
                if (bytes.length !== asset.bytes || asset.sha256 !== undefined && hash(bytes) !== asset.sha256)
                    throw changed();
                return bytes;
            }
            finally {
                await handle.close();
            }
        }
        catch (error) {
            if (missing(error))
                throw changed();
            throw error;
        }
    }
    async unlinkUpload(file) {
        try {
            await this.checkPath(dirname(file));
            await unlink(file);
        }
        catch { /* Metadata is authoritative. Preserve a file we cannot safely unlink. */ }
    }
    async upload(id, revision, name, bytes) {
        if (!bytes.length || bytes.length > 20 * 1024 * 1024)
            throw new MediaError('单个素材需为 1 字节–20 MB。', 'ASSET_SIZE');
        const ext = extname(name).toLowerCase();
        const isPng = bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        const isJpg = bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
        const isWebp = bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
        const isWav = bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE';
        const isMp3 = bytes.length >= 3 && (bytes.toString('ascii', 0, 3) === 'ID3' || (bytes[0] === 255 && (bytes[1] & 224) === 224));
        const isIsoBmff = bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp';
        let kind, suffix;
        if (ext === '.png' && isPng) {
            kind = 'image';
            suffix = '.png';
        }
        else if (['.jpg', '.jpeg'].includes(ext) && isJpg) {
            kind = 'image';
            suffix = '.jpg';
        }
        else if (ext === '.webp' && isWebp) {
            kind = 'image';
            suffix = '.webp';
        }
        else if (ext === '.wav' && isWav) {
            kind = 'audio';
            suffix = '.wav';
        }
        else if (ext === '.mp3' && isMp3) {
            kind = 'audio';
            suffix = '.mp3';
        }
        else if (ext === '.m4a' && isIsoBmff) {
            kind = 'audio';
            suffix = '.m4a';
        }
        else if (ext === '.mp4' && isIsoBmff) {
            kind = 'video';
            suffix = '.mp4';
        }
        else
            throw new MediaError('仅支持内容与扩展名一致的 PNG、JPEG、WebP、MP3、WAV、M4A 或 MP4。', 'ASSET_FORMAT');
        let writtenFile;
        // Snapshot the caller's buffer before waiting for a concurrent edit.
        bytes = Buffer.from(bytes);
        return this.change(id, revision, async (p) => {
            if (p.assets.length >= 12 || p.assets.reduce((n, a) => n + a.bytes, 0) + bytes.length > 40 * 1024 * 1024)
                throw new MediaError('每个项目最多 12 个素材、合计 40 MB。', 'ASSET_LIMIT');
            if (kind !== 'image' && p.assets.some(a => a.kind === kind))
                throw new MediaError(kind === 'audio' ? '已有背景音频，请先移除再替换。' : '已有背景视频，请先移除再替换。', kind === 'audio' ? 'AUDIO_EXISTS' : 'VIDEO_EXISTS');
            const assetId = randomUUID(), dir = join(await this.path(id), 'assets');
            await mkdir(dir, { recursive: true });
            if ((await lstat(dir)).isSymbolicLink())
                throw new MediaError('素材目录不能是符号链接或目录联接。', 'STORAGE_UNSAFE');
            await this.checkPath(dir);
            const asset = { id: assetId, name: name.replace(/[\x00-\x1f/\\]/g, '_').slice(0, 100), file: assetId + suffix, kind, bytes: bytes.length, sha256: hash(bytes) };
            const destination = join(dir, asset.file);
            const handle = await open(destination, 'wx', 0o600);
            writtenFile = destination;
            try {
                await handle.writeFile(bytes);
                await handle.sync();
            }
            finally {
                await handle.close();
            }
            p.assets.push(asset);
        }, true, async (committed) => {
            if (!committed && writtenFile)
                await this.unlinkUpload(writtenFile);
        });
    }
    async removeAsset(id, revision, assetId) {
        let file;
        return this.change(id, revision, async (p) => {
            const a = p.assets.find(a => a.id === mediaId(assetId));
            if (!a)
                throw new MediaError('素材不存在。', 'ASSET_NOT_FOUND');
            const dir = join(await this.path(id), 'assets');
            try {
                await this.checkPath(dir);
                if (!(await lstat(dir)).isDirectory())
                    throw unsafe();
                file = join(dir, a.file);
            }
            catch (error) {
                if (!missing(error))
                    throw error;
            }
            p.assets = p.assets.filter(a => a.id !== assetId);
        }, true, async (committed) => {
            // Unlink only our own reference, never a resolved symlink target.
            if (committed && file)
                await this.unlinkUpload(file);
        });
    }
    async snapshot(id, revision) {
        const dir = await this.path(id), unlock = await lock(dir);
        try {
            const project = await this.get(id);
            if (project.revision !== revision)
                throw new MediaConflict('项目已更新，请保存并重新预览。');
            const assets = new Map();
            for (const a of project.assets)
                assets.set(a.file, await this.assetBytes(id, a));
            return { project, assets };
        }
        finally {
            await unlock();
        }
    }
}
