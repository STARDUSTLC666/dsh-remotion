import { setTimeout as delay } from 'node:timers/promises';
import { MediaError } from './media-templates.js';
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
/** The deadline includes in-flight HTTP probes and intervals, not just iteration count. */
export async function waitForPreview(url, signal, exited, options = {}) {
    const deadline = AbortSignal.timeout(options.timeoutMs ?? 90000);
    const stop = AbortSignal.any([signal, deadline]);
    while (!exited()) {
        signal.throwIfAborted();
        if (deadline.aborted)
            return false;
        try {
            const response = await fetch(url, { signal: AbortSignal.any([stop, AbortSignal.timeout(options.fetchTimeoutMs ?? 1500)]) });
            const ready = response.ok;
            void response.body?.cancel().catch(() => { });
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
