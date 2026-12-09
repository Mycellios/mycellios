import { randomUUID } from "node:crypto";
import type { PageBrowserCommand, PageBrowserResult } from "@rakazo/adapter-kit";

export interface SharedPage {
  validate(): Promise<void>;
  execute(code: string): Promise<unknown>;
  navigate(url: string): Promise<void>;
  url(): string;
  title(): string;
  loading(): boolean;
  version(): string;
}

/** Fixed code in a private isolated world. Pages cannot read refs or call application tools. */
const snapshotScript = (token: string) => `(() => {
  const refs = new Map(); const elements = [];
  const signature = el => [el.tagName, el.getAttribute('type'), el.getAttribute('aria-label'), el.getAttribute('href'), (el.textContent || '').trim().slice(0, 160)].join('|');
  const nodes = document.querySelectorAll('a,button,input,textarea,select,[role="button"],[contenteditable="true"]');
  for (const el of nodes) {
    if (elements.length >= 160) break;
    const rect = el.getBoundingClientRect();
    if (!el.isConnected || rect.width <= 0 || rect.height <= 0 || getComputedStyle(el).visibility === 'hidden') continue;
    const ref = ${JSON.stringify(token)} + ':' + elements.length;
    refs.set(ref, { el, signature: signature(el) });
    const role = el.getAttribute('role') || el.tagName.toLowerCase();
    const name = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.innerText || el.getAttribute('title') || '').slice(0, 160);
    elements.push({ ref, role, name, tag: el.tagName.toLowerCase() });
  }
  globalThis.__mycelliosPage = { refs, signature, document };
  const text = (document.body?.innerText || '').slice(0, 10000);
  return { elements, tree: text + '\\n' + elements.map(e => '['+e.ref+'] '+e.role+' '+e.name).join('\\n') };
})()`;

const actionScript = (
  action: Extract<PageBrowserCommand, { command: "act" }>["actions"][number],
) => `(() => {
  const action = ${JSON.stringify(action)};
  const state = globalThis.__mycelliosPage; const saved = state?.refs.get(action.ref); const el = saved?.el;
  if (!el || !el.isConnected || state.document !== document || state.signature(el) !== saved.signature) throw new Error('Element changed. Take a new snapshot.');
  if (el.disabled || el.getAttribute('aria-disabled') === 'true') throw new Error('Element is disabled.');
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0 || getComputedStyle(el).visibility === 'hidden') throw new Error('Element is hidden.');
  if (action.kind === 'upload') throw new Error('File upload is unavailable in the shared browser.');
  if (action.kind === 'click') { el.scrollIntoView({block:'center'}); el.click(); return true; }
  const input = el instanceof HTMLInputElement, area = el instanceof HTMLTextAreaElement;
  if (!input && !area) throw new Error('Choose a text input.');
  if (input && !['text','search','email','url','tel','password','number'].includes(el.type)) throw new Error('Unsupported input type.');
  if (action.origin && action.origin !== location.origin) throw new Error('Page origin changed.');
  if (action.field === 'password' && (!input || el.type !== 'password' || !action.origin)) throw new Error('Password requires its exact origin and a password field.');
  if (input && el.type === 'password' && (action.field !== 'password' || !action.origin)) throw new Error('Use the protected saved-login operation for passwords.');
  if (el.readOnly) throw new Error('Input is read only.');
  el.scrollIntoView({block:'center'}); el.focus();
  if (document.activeElement !== el || !el.isConnected || (action.origin && location.origin !== action.origin)) throw new Error('Input focus changed.');
  const setter = Object.getOwnPropertyDescriptor(input ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, 'value').set;
  setter.call(el, action.kind === 'type' ? el.value + action.text : action.text);
  el.dispatchEvent(new Event('input', {bubbles:true}));
  el.dispatchEvent(new Event('change', {bubbles:true}));
  return true;
})()`;

export async function driveSharedPage(
  page: SharedPage,
  request: PageBrowserCommand,
  signal: AbortSignal,
): Promise<PageBrowserResult> {
  let completed = 0,
    mutation = false;
  const check = async () => {
    signal.throwIfAborted();
    await page.validate();
    signal.throwIfAborted();
  };
  try {
    await check();
    if (request.command === "navigate") {
      const url = new URL(request.url);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
        throw new Error("Use an HTTP or HTTPS URL without credentials.");
      mutation = true;
      await page.navigate(url.href);
      await check();
    } else if (request.command === "act") {
      // Refuse unsupported batches before any action can mutate the page.
      if (request.actions.some((step) => step.kind === "upload"))
        throw new Error("File upload is unavailable in the shared browser.");
      for (const step of request.actions) {
        await check();
        if (!step.ref.startsWith(page.version() + ":")) throw new Error("Stale browser reference.");
        mutation = true;
        await page.execute(actionScript(step));
        completed++;
        await check();
      }
    }
    const snapshot = (await page.execute(snapshotScript(page.version() + ":" + randomUUID()))) as {
      tree: string;
      elements: NonNullable<PageBrowserResult["elements"]>;
    };
    await check();
    if (!snapshot || typeof snapshot.tree !== "string" || !Array.isArray(snapshot.elements))
      throw new Error("The page snapshot is unavailable.");
    return {
      ok: true,
      surface: "shared",
      completed,
      url: page.url(),
      title: page.title().slice(0, 200),
      loading: page.loading(),
      tree: snapshot.tree.slice(0, 40000),
      elements: snapshot.elements.slice(0, 160),
    };
  } catch {
    // Do not expose script arguments (which may contain a saved password) or switch browsers.
    return {
      ok: false,
      surface: "shared",
      completed,
      uncertain: mutation,
      url: "",
      title: "",
      error:
        "Shared browser action stopped. Open the owning conversation and browser, then observe the current page before continuing.",
    };
  }
}
