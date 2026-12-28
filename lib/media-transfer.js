import { createHash } from 'node:crypto';
import { MediaError } from './media-templates.js';
const authority = /^(?:[a-z0-9._-]+|\[[a-f0-9:.]+\])(?::\d{1,5})?$/i;
export function checkMediaOrigin(request) {
    const origin = request.headers.get('origin'), site = request.headers.get('sec-fetch-site');
    const denied = () => new MediaError('请从 DSH 页面操作。', 'ORIGIN_FORBIDDEN', 403);
    if (request.method === 'POST' && request.headers.get('x-dsh-media') !== '1')
        throw denied();
    if (origin === 'dsh-app://app')
        return;
    if (site && site !== 'same-origin' && site !== 'none')
        throw denied();
    if (origin === null)
        return;
    // A TLS bridge preserves the public Host while rewriting the URL to HTTP.
    // Compare normalized ports but reject paths and userinfo before URL parsing.
    const host = request.headers.get('host'), raw = /^https?:\/\/(.+)$/i.exec(origin)?.[1];
    if (!raw || !authority.test(raw) || (host !== null && !authority.test(host)))
        throw denied();
    try {
        const source = new URL(origin), target = new URL(request.url);
        const bridge = target.protocol === 'http:' && source.protocol === 'https:' && host !== null;
        if (target.protocol !== source.protocol && !bridge)
            throw denied();
        const expected = host ? new URL(source.protocol + '//' + host) : target;
        if (source.host !== expected.host)
            throw denied();
    }
    catch {
        throw denied();
    }
}
// On the DSH streaming bridge returning before a small body is consumed can
// reset the connection before the client gets its 4xx. Never wait for a large
// or idle producer. Discard the bytes without interpreting them as an action.
export async function finishRejectedPost(request) {
    if (request.method !== 'POST' || !request.body || request.bodyUsed || request.body.locked)
        return;
    const reader = request.body.getReader();
    const stop = () => { void reader.cancel().catch(() => { }); };
    const timer = setTimeout(stop, 300);
    try {
        for (let i = 0, bytes = 0; i < 64 && bytes <= 16384 && !request.signal.aborted; i++) {
            const part = await reader.read();
            if (part.done)
                return;
            bytes += part.value.byteLength;
        }
        stop();
    }
    catch { /* Preserve the original denial. */ }
    finally {
        clearTimeout(timer);
        reader.releaseLock();
    }
}
const uploadLimit = 20 * 1024 * 1024;
export async function readMediaUpload(request) {
    const raw = request.headers.get('content-length');
    const invalid = () => new MediaError('素材传输不完整，请重新上传。', 'ASSET_INCOMPLETE');
    const oversized = () => new MediaError('单个素材不能超过 20 MB。', 'ASSET_SIZE');
    if (raw !== null && !/^\d+$/.test(raw))
        throw invalid();
    if (raw !== null && Number(raw) > uploadLimit)
        throw oversized();
    const reader = request.body?.getReader();
    if (!reader)
        throw new MediaError('请选择素材。', 'ASSET_REQUIRED');
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(120_000)]);
    const stop = () => { void reader.cancel().catch(() => { }); };
    signal.addEventListener('abort', stop, { once: true });
    // Copy fragmented reads into a bounded, geometrically growing buffer.
    let bytes = Buffer.alloc(0), used = 0;
    try {
        while (true) {
            signal.throwIfAborted();
            const part = await reader.read();
            signal.throwIfAborted();
            if (part.done)
                break;
            const needed = used + part.value.byteLength;
            if (needed > uploadLimit)
                throw oversized();
            if (raw !== null && needed > Number(raw))
                throw invalid();
            if (needed > bytes.length) {
                const next = Buffer.allocUnsafe(Math.min(uploadLimit, Math.max(65536, bytes.length * 2, needed)));
                bytes.copy(next, 0, 0, used);
                bytes = next;
            }
            bytes.set(part.value, used);
            used = needed;
        }
        if (raw !== null && Number(raw) !== used)
            throw invalid();
        return bytes.subarray(0, used);
    }
    catch (err) {
        if (signal.aborted)
            throw new MediaError('素材上传已取消或超时，请重新上传。', 'UPLOAD_CANCELLED', 408);
        throw err;
    }
    finally {
        signal.removeEventListener('abort', stop);
        stop();
        reader.releaseLock();
    }
}
// Use the same open file description for the digest and the response. A video
// player may issue dozens of ranges. Cache only a bounded set of verified file
// identities and invalidate on any size, inode, mtime or ctime change.
export class DownloadChecks {
    verified = new Set();
    async check(handle, expected, signal) {
        const changed = () => new MediaError('文件已变化，请重新上传素材或重新导出视频。', 'FILE_CHANGED', 409);
        signal.throwIfAborted();
        const stat = await handle.stat({ bigint: true });
        if (!stat.isFile() || stat.size !== BigInt(expected.bytes))
            throw changed();
        const key = [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs, expected.sha256].join(':');
        if (!expected.sha256 || this.verified.has(key))
            return;
        const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(256 * 1024);
        let offset = 0;
        while (offset < expected.bytes) {
            signal.throwIfAborted();
            const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, expected.bytes - offset), offset);
            if (!bytesRead)
                throw changed();
            hash.update(buffer.subarray(0, bytesRead));
            offset += bytesRead;
        }
        const after = await handle.stat({ bigint: true });
        if (stat.size !== after.size || stat.ctimeNs !== after.ctimeNs || stat.mtimeNs !== after.mtimeNs || hash.digest('hex') !== expected.sha256)
            throw changed();
        if (this.verified.size >= 64)
            this.verified.delete(this.verified.values().next().value);
        if (stat.ino !== 0n)
            this.verified.add(key);
    }
}
