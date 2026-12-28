import { createHash } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { MediaError } from './media-templates.js';
/** Validate and fingerprint a single stable renderer output with bounded memory. */
export async function inspectRender(file, signal) {
    signal.throwIfAborted();
    const invalid = () => new MediaError('MP4 输出无效或已改变，请查看运行记录。原工程已保留。', 'OUTPUT_INVALID');
    const before = await lstat(file);
    if (!before.isFile() || before.nlink !== 1)
        throw invalid();
    if (before.size < 100 || before.size > 200 * 1024 * 1024)
        throw new MediaError('MP4 输出为空或超过 200 MB，请检查运行记录。原工程已保留。', 'OUTPUT_INVALID');
    const handle = await open(file, 'r');
    try {
        const opened = await handle.stat();
        if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size)
            throw invalid();
        const hash = createHash('sha256'), chunk = Buffer.allocUnsafe(Math.min(before.size, 256 * 1024));
        let bytes = 0;
        while (bytes < before.size) {
            signal.throwIfAborted();
            const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, before.size - bytes), bytes);
            if (!bytesRead)
                throw invalid();
            if (bytes === 0 && (bytesRead < 8 || chunk.toString('latin1', 4, 8) !== 'ftyp'))
                throw invalid();
            hash.update(chunk.subarray(0, bytesRead));
            bytes += bytesRead;
        }
        const after = await lstat(file);
        if (after.dev !== before.dev || after.ino !== before.ino || after.size !== bytes || after.ctimeMs !== before.ctimeMs)
            throw invalid();
        return { bytes, sha256: hash.digest('hex') };
    }
    finally {
        await handle.close();
    }
}
/** Bound allocation while reading rather than after Request.text() materializes it. */
export async function readBoundedJson(request, limit = 16384) {
    const reader = request.body?.getReader();
    if (!reader)
        throw new MediaError('请求格式无效。', 'BAD_REQUEST');
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10000)]);
    const cancel = () => { void reader.cancel(signal.reason).catch(() => { }); };
    signal.addEventListener('abort', cancel, { once: true });
    const chunks = [];
    let size = 0;
    try {
        while (true) {
            signal.throwIfAborted();
            const chunk = await reader.read();
            signal.throwIfAborted();
            if (chunk.done)
                break;
            size += chunk.value.byteLength;
            if (size > limit)
                throw new MediaError('请求过大。', 'BAD_REQUEST');
            if (chunk.value.byteLength)
                chunks.push(chunk.value);
        }
        let value;
        try {
            value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
        }
        catch {
            // Parser diagnostics can contain fragments of the submitted document.
            throw new MediaError('请求格式无效。', 'BAD_REQUEST');
        }
        if (!value || typeof value !== 'object' || Array.isArray(value))
            throw new MediaError('请求格式无效。', 'BAD_REQUEST');
        return value;
    }
    finally {
        signal.removeEventListener('abort', cancel);
        // Cleanup must not let an uncooperative producer defeat the read deadline.
        void reader.cancel().catch(() => { });
        reader.releaseLock();
    }
}
// Studio may redirect "/" to a project path. A response from a different
// host or port cannot establish that the new foreground process is ready.
async function probePreview(url, signal) {
    let target = new URL(url);
    for (let hop = 0; hop <= 4; hop++) {
        const response = await fetch(target.href, { signal, redirect: 'manual' });
        void response.body?.cancel().catch(() => { });
        if (response.ok)
            return true;
        if (![301, 302, 303, 307, 308].includes(response.status))
            return false;
        const location = response.headers.get('location');
        if (!location)
            return false;
        const next = new URL(location, target);
        if (next.origin !== target.origin)
            return false;
        target = next;
    }
    return false;
}
/** The deadline includes in-flight HTTP probes and intervals, not just iteration count. */
export async function waitForPreview(url, signal, exited, options = {}) {
    const deadline = AbortSignal.timeout(options.timeoutMs ?? 90000);
    const stop = AbortSignal.any([signal, deadline]);
    while (!exited()) {
        signal.throwIfAborted();
        if (deadline.aborted)
            return false;
        try {
            const ready = await probePreview(url, AbortSignal.any([stop, AbortSignal.timeout(options.fetchTimeoutMs ?? 1500)]));
            signal.throwIfAborted();
            if (deadline.aborted)
                return false;
            if (ready && !exited())
                return true;
        }
        catch {
            signal.throwIfAborted();
            if (deadline.aborted)
                return false;
        }
        if (exited())
            return false;
        try {
            await delay(options.pollMs ?? 500, undefined, { signal: stop });
        }
        catch {
            signal.throwIfAborted();
            return false;
        }
    }
    signal.throwIfAborted();
    return false;
}
