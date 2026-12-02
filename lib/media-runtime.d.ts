/** Bound allocation while reading rather than after Request.text() materializes it. */
export declare function readBoundedJson(request: Request, limit?: number): Promise<Record<string, unknown>>;
interface PreviewOptions {
    timeoutMs?: number;
    pollMs?: number;
    fetchTimeoutMs?: number;
}
/** The deadline includes in-flight HTTP probes and intervals, not just iteration count. */
export declare function waitForPreview(url: string, signal: AbortSignal, exited: () => boolean, options?: PreviewOptions): Promise<boolean>;
export {};
