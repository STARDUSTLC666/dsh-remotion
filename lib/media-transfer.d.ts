import type { FileHandle } from 'node:fs/promises';
export declare function checkMediaOrigin(request: Request): void;
export declare function finishRejectedPost(request: Request): Promise<void>;
export declare function readMediaUpload(request: Request): Promise<Buffer>;
export declare class DownloadChecks {
    private verified;
    check(handle: FileHandle, expected: {
        bytes: number;
        sha256?: string;
    }, signal: AbortSignal): Promise<void>;
}
