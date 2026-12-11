import {z} from "zod";

/** Mico demo videos: a public website recorded by the external render service, billed in Credits. */
export const DEMO_VIDEO_MODEL_ID="mycellios/demo-video";
export const DEMO_VIDEO_FORMATS=["16x9","9x16","1x1"] as const;
export type DemoVideoFormat=(typeof DEMO_VIDEO_FORMATS)[number];
/** The render service never produces a longer video, so no quote may assume more. */
export const DEMO_VIDEO_MAX_SECONDS=180;
/** Mirrors the chat attachment limit (`ATTACHMENT_MAX_BYTES` in the Agent contracts). */
export const DEMO_VIDEO_MAX_OUTPUT_BYTES=10*1024*1024;
export const DEMO_VIDEO_MIN_OUTPUT_BYTES=1024*1024;

const text=(max:number)=>z.string().max(max);
const selector=z.string().min(1).max(500);
const ms=(max:number)=>z.number().finite().nonnegative().max(max);
const coord=z.number().finite().min(-10000).max(10000);
const target=z.union([selector,z.object({x:coord,y:coord}).strict()]);
const timing={ms:ms(15000).positive().optional(),after:ms(15000).optional(),focus:target.optional()};
const action=z.union([
 z.object({click:selector,...timing}).strict(),
 z.object({hover:selector,...timing}).strict(),
 z.object({move:target,...timing}).strict(),
 z.object({scroll:z.union([coord,selector]),...timing}).strict(),
 z.object({type:z.object({selector,text:text(2000),submit:z.boolean().optional(),replace:z.boolean().optional()}).strict(),...timing}).strict(),
 z.object({press:z.string().min(1).max(40),selector:selector.optional(),...timing}).strict(),
 z.object({wait:ms(15000)}).strict(),
]);
const scene=z.object({
 url:text(500).optional(),
 caption:text(300).optional(),
 voiceover:text(600).min(1).optional(),
 actions:z.array(action).max(24).optional(),
 focus:selector.optional(),
 motion:z.boolean().optional(),
 zoom:z.number().min(1).max(4).optional(),
 durationMs:ms(30000).positive().optional(),
}).strict();
const voice=z.object({
 enabled:z.boolean(),lang:z.literal("en"),
 pronounce:z.record(z.string().min(1).max(60),z.string().min(1).max(120)).refine(v=>Object.keys(v).length<=64).optional(),
}).strict();

/**
 * The subset of the render service's screenplay Micos may use. No `storage` and no third-party
 * loading: the coordinator, not the model, decides what the recorder may ask for.
 */
export const DemoVideoScreenplaySchema=z.object({
 title:z.string().min(1).max(120),
 subtitle:text(200).optional(),
 tagline:text(200).optional(),
 voice:voice.optional(),
 introMs:ms(10000).optional(),
 outroMs:ms(10000).optional(),
 scenes:z.array(scene).min(1).max(16),
}).strict();
export type DemoVideoScreenplay=z.infer<typeof DemoVideoScreenplaySchema>;

const publicUrl=z.string().max(2000).refine(value=>{
 try{const url=new URL(value);return url.protocol==="https:"&&!url.username&&!url.password&&!url.hash;}catch{return false;}
},"demo_video_url_invalid");

export const ManagedDemoVideoRequestSchema=z.object({
 model:z.literal(DEMO_VIDEO_MODEL_ID),
 url:publicUrl,
 screenplay:DemoVideoScreenplaySchema,
 formats:z.array(z.enum(DEMO_VIDEO_FORMATS)).min(1).max(DEMO_VIDEO_FORMATS.length)
  .refine(list=>new Set(list).size===list.length,"demo_video_formats_duplicated"),
 voice:z.boolean(),
 /** Per-file size ceiling the recorder encodes to, so the MP4 fits a chat attachment. */
 maxBytes:z.number().int().min(DEMO_VIDEO_MIN_OUTPUT_BYTES).max(DEMO_VIDEO_MAX_OUTPUT_BYTES),
}).strict();
export type ManagedDemoVideoRequest=z.infer<typeof ManagedDemoVideoRequestSchema>;

/** Saved before the paid submission so a lost response can be recovered with the same key. */
export interface ManagedDemoVideoJob {
 /** Render-service job id; empty until the service accepted the submission. */
 id:string;
 /** The purchase key sent as Idempotency-Key. */
 key:string;
 tenant:string;
 formats:DemoVideoFormat[];
 maxBytes:number;
 /** The quoted maximum; a settlement never exceeds it. */
 maximumUsd:string;
 /** The exact body of the one submission, replayed only under the same Idempotency-Key. */
 body:Record<string,unknown>;
}
