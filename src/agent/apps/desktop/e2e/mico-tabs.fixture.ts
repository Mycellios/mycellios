/** Real Shell, IPC, Git worktrees and services, with an isolated deterministic Mico. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { app, BrowserWindow, ipcMain } from "electron";
import { installDevelopmentProjects } from "../src/development-projects-ipc.js";
import { installProjectBrowser } from "../src/project-browser.js";
import { nativePreviewScope } from "../src/project-session.js";

const data = process.env.MYCELLIOS_PROJECT_FIXTURE_DATA!;
const assets = process.env.MYCELLIOS_PROJECT_FIXTURE_ASSETS!;
app.setPath("userData", path.join(data, "profile"));
app.setPath("documents", path.join(data, "documents"));
app.commandLine.appendSwitch("disable-gpu");
void app.whenReady().then(async () => {
  const stamp = new Date().toISOString();
  const bot = { id: "fixture-mico", spaceId: "fixture-space", name: "Developer", title: "", description: "", instructions: "Keep the existing project", color: "forest", notifyOnFinish: false, pinned: false, sectionId: null, archivedAt: null, unread: false, parentBotId: null, memoryScope: null, threadId: "main-thread", preview: "Primary conversation stays here.", status: "idle", computerMode: "team", updatedAt: stamp, createdAt: stamp, voiceId: null, autoSpeak: false, modelProvider: "fixture", modelId: "existing-model", thinkingLevel: null, teamChatAmbientEnabled: false, teamChatRules: "", webhookConfigured: false, spawnKey: null, fleetManagement: false };
  const me = { userId: "fixture-user", email: "fixture@example.invalid", name: "Local", spaceId: "fixture-space", isDeploymentOwner: false, ticketBoardEnabled: false, phoneCallsEnabled: false, needsModel: false, defaultProvider: "fixture", defaultModel: "existing-model", hostCredentialProvider: null, hostCredentialSource: null, computerHost: null, canChooseHostComputer: false, sandboxProvider: "none", avatarStyle: "mushroom", billingEnabled: false };
  const messages = new Map<string, any[]>();
  const branches = new Map<string, any>();
  let releaseQueue = false;
  let browser: ReturnType<typeof installProjectBrowser>;
  const message = (threadId: string, role: string, text: string) => {
    const rows = messages.get(threadId) ?? [];
    rows.push({ id: randomUUID(), seq: rows.length, role, blocks: [{ kind: "text", text }], botId: role === "bot" ? bot.id : null, runId: role === "bot" ? randomUUID() : null, createdAt: stamp }); messages.set(threadId, rows);
  };
  message("main-thread", "bot", "Primary conversation stays here.");
  const snapshot = (threadId: string) => ({ threadId, botId: bot.id, cursor: -1, messages: messages.get(threadId) ?? [], olderCursor: null, run: null, activeRuns: [] });
  const reserve = createServer(); await new Promise<void>((resolve) => reserve.listen(0, "127.0.0.1", resolve));
  const address = reserve.address(); assert(address && typeof address !== "string");
  await new Promise<void>((resolve) => reserve.close(() => resolve()));
  const previewUrl = `http://127.0.0.1:${address.port}/`;
  const calls: string[] = [];
  const errors: unknown[] = [];
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url!, "http://fixture");
      response.setHeader("content-type", "application/json");
      if (url.pathname.endsWith("/api/auth/get-session")) {
        response.end(JSON.stringify({ user: { id: me.userId, name: me.name, email: me.email, emailVerified: true, createdAt: stamp, updatedAt: stamp }, session: { id: "fixture-session", userId: me.userId, token: "anonymous-fixture", expiresAt: "2099-01-01T00:00:00.000Z", createdAt: stamp, updatedAt: stamp } })); return;
      }
      if(url.pathname==='/api/monitoring/config'){response.end(JSON.stringify({dsn:null}));return;}
      if(url.pathname==='/api/monitoring/report'){let payload='';for await(const chunk of request)payload+=chunk;errors.push(payload);response.end('{}');return;}
      if (url.pathname === "/fixture-proof") { response.end(JSON.stringify({ calls, errors, messages: Object.fromEntries(messages), previewUrl })); return; }
      if (url.pathname === "/fixture-release") { releaseQueue=true;response.end('{}');return; }
      if (url.pathname === "/fixture-long") { message("main-thread","bot","El cambio está listo para revisar. "+"Checkpoint interno, hashes y evidencias técnicas conservadas para consulta. ".repeat(30));response.end('{}');return; }
      if (url.pathname === "/fixture-browser") {
        let text='';for await(const chunk of request)text+=chunk;
        response.end(JSON.stringify(await browser.operate(JSON.parse(text),new AbortController().signal,async(scope)=>{
          assert.equal(scope,nativePreviewScope(origin,win.webContents.getURL(),[me.userId,me.spaceId]));
        })));return;
      }
      if (url.pathname.includes("/rpc/")) {
        const method = url.pathname.split("/rpc/")[1]!;
        calls.push(method);
        let text = ""; for await (const chunk of request) text += chunk;
        const input = text ? JSON.parse(text).json ?? {} : {};
        let value: any;
        if (method === "bootstrap") value = { me, bots: [bot], groups: [], botSections: [], archivedBots: [], archivedGroups: [], thread: snapshot("main-thread"), routines: [], spaces: [{ id: "fixture-space", name: "Local", slug: "local", role: "owner", createdAt: stamp }] };
        else if (method === "me") value = me;
        else if (method === "bots/list") value = [bot];
        else if (method === "bots/get") value = bot;
        else if (method === "development/capabilities") value = {branches:true,idleQueue:true};
        else if (method === "development/branch") {
          const threadId=`task-${input.taskKey}`,source=input.taskThreadId??"main-thread";
          if(!branches.has(threadId)) {
            const rows=messages.get(source)??[],index=rows.findIndex((row)=>row.id===input.messageId);assert(index>=0);
            messages.set(threadId,rows.slice(0,index+1).map((row)=>({...row,id:randomUUID(),runId:null})));
            branches.set(threadId,{threadId:source,messageId:input.messageId,taskKey:source.startsWith('task-')?source.slice(5):null,throughSeq:index});
          }
          value={threadId};
        }
        else if (method === "development/open") value = { threadId: `task-${input.taskKey}`, ...(branches.has(`task-${input.taskKey}`)?{branchSource:branches.get(`task-${input.taskKey}`)}:{}) };
        else if (method === "threads/get") value = snapshot(input.taskThreadId ?? "main-thread");
        else if (method === "threads/head") value = { threadId: input.taskThreadId ?? "main-thread", cursor: -1 };
        else if (method === "threads/messages") value = { threadId: input.taskThreadId ?? "main-thread", messages: [], olderCursor: null };
        else if (method === "threads/subscribe") { response.setHeader("content-type", "text/event-stream"); response.write(": connected\n\n"); const keep = setInterval(() => response.write(": keepalive\n\n"), 1000); response.on("close", () => clearInterval(keep)); return; }
        else if (method.endsWith("/list") || method.endsWith("/catalog") || method === "bots/archived" || method === "groups/archived") value = [];
        else if (method === "voice/status") value = { ready: false, transcribe: false, synthesize: false };
        else if (method === "billing/status") value = { access: true, canManage: false, trialAvailable: false, trialDays: 0, state: "none", price: null, seats: 1, trialEndsAt: null, currentPeriodEndsAt: null, cancelAtPeriodEnd: false, hasCustomer: false };
        else if (method === "artifacts/create") value = { id: randomUUID(), name: input.name, mimeType: input.mimeType };
        else if (method === "threads/send") throw new Error("A task must never fall back to the main-chat send");
        else value = { ok: true };
        response.end(JSON.stringify({ json: value })); return;
      }
      if (url.pathname.includes("/api/")) { response.end("null"); return; }
      const target = path.resolve(assets, `.${url.pathname}`);
      if (!target.startsWith(path.resolve(assets) + path.sep)) throw new Error("Invalid asset path");
      const isAsset = /\.(js|css|woff2|svg|png|webmanifest)$/.test(target);
      const file = isAsset ? target : path.join(assets, "index.html");
      let bytes = await readFile(file);
      if (!isAsset) bytes = Buffer.from(bytes.toString().replace("<head>", '<head><script>localStorage.setItem("rakazo.uiLocale","es");localStorage.setItem("mycellios.uiLocaleConfirmed","es");localStorage.setItem("rakazo:space-id","fixture-space")</script>'));
      response.setHeader("content-type", file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : file.endsWith(".html") ? "text/html" : "application/octet-stream"); response.end(bytes);
    } catch (error) { response.writeHead(500); response.end(JSON.stringify({ error: { message: String(error) } })); }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const listener = server.address(); assert(listener && typeof listener !== "string");
  const origin = `http://127.0.0.1:${listener.port}`;
  const win = new BrowserWindow({ width: 1440, height: 950, show: process.env.MYCELLIOS_FIXTURE_REVIEW === "1", webPreferences: { preload: path.join(import.meta.dirname, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  win.webContents.session.webRequest.onBeforeRequest((details, callback) => {
    const url = new URL(details.url); callback({ cancel: !['127.0.0.1','localhost','[::1]'].includes(url.hostname) && !['data:','blob:'].includes(url.protocol) });
  });
  ipcMain.handle("desktop.appInfo", () => ({ version: "0.3.11", platform: process.platform, packaged: false }));
  const projects = installDevelopmentProjects({ storage: path.join(data, "records"), context: async (event) => {
    assert(event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame && new URL(win.webContents.getURL()).origin === origin);
    return { scope: "fixture-account/fixture-space", canExecute: true };
  }, discoverModel: async () => undefined, micos: {
    list: async () => [bot], get: async () => bot,
    execute: (options) => {
      let stopped = false;
      const complete = (async () => {
        const threadId = `task-${options.task.id}`;
        await options.onThread(threadId);
        options.onAccepted?.();
        if (options.background) {
          calls.push("fixture/project_prepare");
          await mkdir(path.join(options.cwd, ".mycellios"), { recursive: true });
          const html = `<!doctype html><html><body><h1 id="preview-title">Local task preview</h1><input aria-label="Project title"><button onclick="document.getElementById('preview-title').textContent='Saved by Mico'">Save project</button></body></html>`;
          await writeFile(path.join(options.cwd, "server.cjs"), `require('node:http').createServer((q,r)=>r.end(${JSON.stringify(html)})).listen(${address.port},'127.0.0.1');`);
          const node = process.env.MYCELLIOS_PROJECT_FIXTURE_NODE!;
          const command = process.platform === "win32" ? `& '${node.replaceAll("'", "''")}' server.cjs` : `'${node.replaceAll("'", "'\\''")}' server.cjs`;
          await writeFile(path.join(options.cwd, ".mycellios/run.json"), JSON.stringify({ version: 1, services: [{ id: "web", command, ready: { url: previewUrl, timeoutMs: 10000 } }], profiles: [{ id: "web", name: "Web", services: ["web"], url: previewUrl }, { id: "alternate", name: "Alternate", services: ["web"], url: `${previewUrl}alternate` }] }));
        } else {
          message(threadId, "user", options.text);
          if(options.text==="Hold for queue test")while(!releaseQueue&&!stopped)await new Promise(resolve=>setTimeout(resolve,100));
          await writeFile(path.join(options.cwd, "task.txt"), options.text);
          if (!stopped) { message(threadId, "bot", `Completed: ${options.text}`); options.onEvent({ type: "text", text: `Completed: ${options.text}` }); }
        }
      })();
      return { complete, stop() { stopped = true; } };
    },
  } });
  browser = installProjectBrowser({ getWindow: () => win, authorize: (event) => event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame, scope: async () => nativePreviewScope(origin, win.webContents.getURL(), [me.userId, me.spaceId]) });
  app.once("before-quit", () => { void projects.dispose(); browser.dispose(); server.closeAllConnections(); server.close(); });
  await win.loadURL(`${origin}/app/${bot.id}`);
});
