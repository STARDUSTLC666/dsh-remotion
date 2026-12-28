import { MediaStore, type TrashPathFn, type TrashPathsFn } from './media-store.js';
import { type MediaEngine } from './media-templates.js';
interface MediaJob {
    id: string;
    kind: 'prepare' | 'preview' | 'render';
    projectId?: string;
    revision?: number;
    state: 'running' | 'done' | 'failed' | 'cancelled';
    stage: string;
    stageCode?: string;
    lines: string[];
    url?: string;
    output?: string;
}
/** Resolve from the plugin, never from the currently open video project. */
export declare function installedHyperframes(from?: string): string | null;
export declare class MediaWorkbench {
    readonly engine: MediaEngine;
    readonly store: MediaStore;
    readonly route: string;
    readonly runtime: string;
    private jobs;
    private starting;
    private disposed;
    /** Optional preinstalled HyperFrames package, including its pinned copy of GSAP. */
    readonly installed: string | null;
    constructor(engine: MediaEngine, root?: string, options?: {
        trashPath?: TrashPathFn;
        trashPaths?: TrashPathsFn;
        installed?: string | null;
    });
    private packageDir;
    private explicitBrowserEnv;
    private setStage;
    private safeRemoveRunDir;
    private pruneRunWorkdir;
    private browserFile;
    environment(): Promise<{
        ready: boolean;
        version: string;
        node: string;
        hint: string;
        installed: boolean;
    }>;
    job(id: string): MediaJob;
    private logLine;
    private log;
    private stopChild;
    private run;
    private cli;
    start(kind: MediaJob['kind'], id?: string, revision?: unknown): Promise<MediaJob>;
    private execute;
    cancel(id: string): MediaJob;
    dispose(): void;
    private readonly downloads;
    fetch(request: Request): Promise<Response>;
}
export declare function installMediaWorkbench(ctx: any, engine: MediaEngine): MediaWorkbench;
export {};
