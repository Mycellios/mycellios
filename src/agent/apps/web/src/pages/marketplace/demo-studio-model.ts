/**
 * Demo Studio's form model. It mirrors the make_demo_video tool input (the API proxy validates the
 * same shape with the Agent's schema before anything is forwarded); the checks here only keep an
 * obviously wrong request from leaving the browser and name the first thing to fix.
 */
export const DEMO_FORMATS = ["16x9", "9x16", "1x1"] as const;
export type DemoFormat = (typeof DEMO_FORMATS)[number];
export const MAX_SCENES = 16;
const SCENE_PATH = /^\/(?!\/)[^\s\\]*$/;

export type SceneForm = {
  path: string; caption: string; voiceover: string;
  /** CSS selector of an element to highlight. */
  focus: string;
  /** CSS selector of an element to click; only set when it is the scene's single action. */
  click: string;
  /** Actions the form cannot show (set through the JSON editor); kept as they are. */
  actions: unknown[];
  /** Other scene fields (motion, zoom) set through the JSON editor; kept as they are. */
  extra: Record<string, unknown>;
};
export type DemoForm = { url: string; title: string; format: DemoFormat; voice: boolean; scenes: SceneForm[] };
export type DemoInput = Record<string, unknown>;

export const emptyScene = (): SceneForm => ({ path: "", caption: "", voiceover: "", focus: "", click: "", actions: [], extra: {} });
export const emptyForm = (): DemoForm => ({ url: "", title: "", format: "16x9", voice: false, scenes: [emptyScene()] });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const soleClick = (actions: unknown[]) =>
  actions.length === 1 && isRecord(actions[0]) && Object.keys(actions[0]).length === 1 && typeof actions[0].click === "string"
    ? (actions[0].click as string) : null;

/** The scene's actions as the service expects them: the form's click first, then any it cannot show. */
export const sceneActions = (scene: SceneForm): unknown[] =>
  scene.click.trim() ? [{ click: scene.click.trim() }, ...scene.actions] : scene.actions;

/** Editing is limited to a lone click; any richer action list stays untouched and read-only. */
export const hasAdvancedActions = (scene: SceneForm) => scene.actions.length > 0;

export function toInput(form: DemoForm): DemoInput {
  return {
    url: form.url.trim(),
    ...(form.title.trim() ? { title: form.title.trim() } : {}),
    format: form.format,
    voice: form.voice,
    scenes: form.scenes.map(scene => {
      const actions = sceneActions(scene);
      return {
        ...scene.extra,
        ...(scene.path.trim() ? { url: scene.path.trim() } : {}),
        ...(scene.caption.trim() ? { caption: scene.caption.trim() } : {}),
        ...(scene.voiceover.trim() ? { voiceover: scene.voiceover.trim() } : {}),
        ...(scene.focus.trim() ? { focus: scene.focus.trim() } : {}),
        ...(actions.length ? { actions } : {}),
      };
    }),
  };
}

const KNOWN_SCENE = new Set(["url", "caption", "voiceover", "focus", "actions"]);
const KNOWN_TOP = new Set(["url", "title", "format", "voice", "scenes"]);

/** Reads the JSON editor's text back into the form. Returns an error code instead of throwing. */
export function fromJson(text: string): { form: DemoForm } | { error: "syntax" | "shape" | "unknown_field" | "format" } {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return { error: "syntax" }; }
  if (!isRecord(value) || !Array.isArray(value.scenes)) return { error: "shape" };
  if (Object.keys(value).some(key => !KNOWN_TOP.has(key))) return { error: "unknown_field" };
  if (value.format !== undefined && !(DEMO_FORMATS as readonly unknown[]).includes(value.format)) return { error: "format" };
  const scenes: SceneForm[] = [];
  for (const raw of value.scenes) {
    if (!isRecord(raw)) return { error: "shape" };
    const text = (key: string) => (raw[key] === undefined ? "" : typeof raw[key] === "string" ? (raw[key] as string) : null);
    const [path, caption, voiceover, focus] = [text("url"), text("caption"), text("voiceover"), text("focus")];
    if (path === null || caption === null || voiceover === null || focus === null) return { error: "shape" };
    if (raw.actions !== undefined && !Array.isArray(raw.actions)) return { error: "shape" };
    const actions = (raw.actions as unknown[] | undefined) ?? [];
    const click = soleClick(actions);
    scenes.push({
      path, caption, voiceover, focus,
      click: click ?? "", actions: click === null ? actions : [],
      extra: Object.fromEntries(Object.entries(raw).filter(([key]) => !KNOWN_SCENE.has(key))),
    });
  }
  if (typeof value.url !== "string" && value.url !== undefined) return { error: "shape" };
  if (typeof value.title !== "string" && value.title !== undefined) return { error: "shape" };
  return { form: {
    url: (value.url as string | undefined) ?? "", title: (value.title as string | undefined) ?? "",
    format: (value.format as DemoFormat | undefined) ?? "16x9", voice: value.voice === true, scenes,
  } };
}

export type Issue =
  | { code: "url_missing" | "url_invalid" | "url_private" | "title_long" | "scenes_none" | "scenes_many" }
  | { code: "path" | "caption" | "voiceover" | "selector" | "empty_scene"; scene: number };

const PRIVATE_V4 = /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
/** Mirrors the service's rule that a recorded site is public, https, on the default port, without credentials. */
export function siteIssue(value: string): Issue["code"] | null {
  const raw = value.trim();
  if (!raw) return "url_missing";
  let url: URL;
  try { url = new URL(raw); } catch { return "url_invalid"; }
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.port || raw.length > 2000) return "url_invalid";
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (host === "localhost" || /\.(localhost|local|internal)$/.test(host) || PRIVATE_V4.test(host) || host.includes(":")) return "url_private";
  if (!host.includes(".")) return "url_private";
  return null;
}

export function validate(form: DemoForm): Issue[] {
  const issues: Issue[] = [];
  const site = siteIssue(form.url);
  if (site) issues.push({ code: site as "url_missing" });
  if (form.title.trim().length > 120) issues.push({ code: "title_long" });
  if (form.scenes.length < 1) issues.push({ code: "scenes_none" });
  if (form.scenes.length > MAX_SCENES) issues.push({ code: "scenes_many" });
  form.scenes.forEach((scene, sceneIndex) => {
    const sceneNumber = sceneIndex + 1;
    if (scene.path.trim() && (!SCENE_PATH.test(scene.path.trim()) || scene.path.trim().length > 500)) issues.push({ code: "path", scene: sceneNumber });
    if (scene.caption.trim().length > 300) issues.push({ code: "caption", scene: sceneNumber });
    if (scene.voiceover.trim().length > 600) issues.push({ code: "voiceover", scene: sceneNumber });
    if (scene.focus.trim().length > 500 || scene.click.trim().length > 500) issues.push({ code: "selector", scene: sceneNumber });
    if (!scene.path.trim() && !scene.caption.trim() && !scene.voiceover.trim() && !scene.focus.trim() && !scene.click.trim() && !scene.actions.length)
      issues.push({ code: "empty_scene", scene: sceneNumber });
  });
  return issues;
}

/** True once the person has typed anything worth keeping. */
export const hasContent = (form: DemoForm) => JSON.stringify(form) !== JSON.stringify(emptyForm());
