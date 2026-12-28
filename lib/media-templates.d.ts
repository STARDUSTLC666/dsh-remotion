/** Original managed templates. Visual identity: templates/DESIGN.md. */
export type MediaEngine = 'hyperframes' | 'remotion';
export interface MediaAsset {
    id: string;
    name: string;
    file: string;
    kind: 'image' | 'audio' | 'video';
    bytes: number;
    sha256?: string;
}
export interface MediaFields {
    template: string;
    title: string;
    body: string;
    format: string;
    duration: number;
}
export interface MediaProject extends MediaFields {
    id: string;
    revision: number;
    updated: string;
    assets: MediaAsset[];
    renders: Array<{
        id: string;
        revision: number;
        bytes: number;
        sha256?: string;
        created: string;
    }>;
}
export declare class MediaError extends Error {
    readonly code: string;
    readonly status: number;
    constructor(message: string, code: string, status?: number);
}
export declare const MEDIA_VERSIONS: {
    readonly hyperframes: "0.9.77";
    readonly remotion: "4.0.545";
    readonly gsap: "3.15.0";
};
export declare const MEDIA_TEMPLATES: readonly [{
    readonly id: "title";
    readonly zh: "标题卡";
    readonly en: "Title card";
    readonly description: "一句标题、一段介绍，适合开场与通知。";
}, {
    readonly id: "product";
    readonly zh: "产品介绍";
    readonly en: "Product card";
    readonly description: "深色画布与一张主图，适合产品亮点。";
}, {
    readonly id: "slideshow";
    readonly zh: "图文轮播";
    readonly en: "Slideshow";
    readonly description: "上传的图片依次展示，正文每行对应一页。";
}];
export declare const MEDIA_FORMATS: Record<string, [number, number]>;
export declare function validateFields(value: unknown): MediaFields;
export declare function mediaLayout(p: MediaFields, imageCount: number, size: [number, number]): {
    width: number;
    height: number;
    titleSize: number;
    bodySize: number;
    count: number;
    dark: boolean;
    portrait: boolean;
    problem: string;
};
export declare function projectSources(p: MediaProject, engine: MediaEngine): Record<string, string>;
