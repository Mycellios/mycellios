/** Anonymous fixture: real renderer, IPC, Git and services; deterministic model, no owner profile. */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { app, BrowserWindow } from "electron";
import { installDevelopmentProjects } from "../src/development-projects-ipc.js";
import { installProjectBrowser } from "../src/project-browser.js";

const output = process.env.MYCELLIOS_PROJECT_FIXTURE_OUTPUT!;
const data = process.env.MYCELLIOS_PROJECT_FIXTURE_DATA!;
const assets = process.env.MYCELLIOS_PROJECT_FIXTURE_ASSETS!;
app.setPath("userData", path.join(data, "profile"));
app.setPath("documents", path.join(data, "documents"));
app.commandLine.appendSwitch("disable-gpu");
void app.whenReady().then(async () => {
  const reserve = createServer(); await new Promise<void>((resolve) => reserve.listen(0, "127.0.0.1", resolve));
  const address = reserve.address(); assert(address && typeof address !== "string");
  await new Promise<void>((resolve) => reserve.close(() => resolve()));
  const previewUrl = `http://127.0.0.1:${address.port}/`;
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url!, "http://fixture");
      if (url.pathname.endsWith("/api/auth/get-session")) {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ user: { id: "fixture-user", name: "Fixture", email: "fixture@example.invalid", emailVerified: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, session: { id: "fixture-session", userId: "fixture-user", token: "anonymous-fixture", expiresAt: "2099-01-01T00:00:00.000Z", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } })); return;
      }
      if (url.pathname.includes("/api/") || url.pathname.includes("/rpc/")) { response.writeHead(503); response.end("Anonymous fixture has no account API"); return; }
      const target = path.resolve(assets, `.${url.pathname}`);
      if (!target.startsWith(path.resolve(assets) + path.sep)) throw new Error("Invalid asset path");
      const isAsset = /\.(js|css|woff2|svg|png|webmanifest)$/.test(target);
      const file = isAsset ? target : path.join(assets, "index.html");
      let bytes = await readFile(file);
      if (!isAsset) bytes = Buffer.from(bytes.toString().replace("<head>", '<head><script>localStorage.setItem("rakazo.uiLocale","es");localStorage.setItem("mycellios.uiLocaleConfirmed","es")</script>'));
      const extension = path.extname(file);
      response.setHeader("content-type", extension === ".js" ? "text/javascript" : extension === ".css" ? "text/css" : extension === ".html" ? "text/html" : "application/octet-stream");
      response.end(bytes);
    } catch { response.writeHead(404); response.end("Not found"); }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const listener = server.address(); assert(listener && typeof listener !== "string");
  const origin = `http://127.0.0.1:${listener.port}`;
  const win = new BrowserWindow({ width: 1400, height: 950, title: "Mycellios development review", show: process.env.MYCELLIOS_FIXTURE_REVIEW === "1", webPreferences: { preload: path.join(import.meta.dirname, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  win.on("page-title-updated", (event) => event.preventDefault());
  const projects = installDevelopmentProjects({ storage: path.join(data, "records"), context: async (event) => {
    assert(event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame && new URL(win.webContents.getURL()).origin === origin, "Untrusted fixture caller");
    return { scope: "fixture-account/space", canExecute: true };
  }, discoverModel: async () => undefined, micos:{
    list:async()=>[{id:"fixture-mico",name:"Existing Mico",modelProvider:"fixture",modelId:"existing-model"}],
    get:async()=>({id:"fixture-mico",name:"Existing Mico",modelProvider:"fixture",modelId:"existing-model"}),
    execute:(options)=>{const taskOptions={...options,prompt:options.background?"Prepare this task's portable config":options.text};return fixtureExecute(taskOptions);}
  } });
  function fixtureExecute(options:{cwd:string;prompt:string;onEvent(event:{type:"text";text:string}):void}) {
    let stopped = false;
    const complete = (async () => {
      if (options.prompt.includes("Prepare this task's portable")) {
        await mkdir(path.join(options.cwd, ".mycellios"), { recursive: true });
        await writeFile(path.join(options.cwd, "server.cjs"), `require('node:http').createServer((q,r)=>r.end('<!doctype html><html><body><h1 id="preview-title">Local task preview</h1></body></html>')).listen(${address.port},'127.0.0.1');`);
        const node = process.env.MYCELLIOS_PROJECT_FIXTURE_NODE!;
        const command = process.platform === "win32" ? `& '${node.replaceAll("'", "''")}' server.cjs` : `'${node.replaceAll("'", "'\\''")}' server.cjs`;
        await writeFile(path.join(options.cwd, ".mycellios/run.json"), JSON.stringify({ version: 1, services: [{ id: "web", command, ready: { url: previewUrl, timeoutMs: 10000 } }], profiles: [{ id: "web", name: "Web", services: ["web"], url: previewUrl }, { id: "alternate", name: "Alternate", services: ["web"], url: previewUrl + "alternate" }] }));
      } else await writeFile(path.join(options.cwd, "task.txt"), "Independent task change\n");
      if (!stopped) options.onEvent({ type: "text", text: "Fixture completed this task locally." });
    })();
    return { complete, stop() { stopped = true; } };
  }
  const browser = installProjectBrowser({ getWindow: () => win, authorize: (event) => event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame, scope: async () => `fixture:${new URL(win.webContents.getURL()).pathname}` });
  app.once("before-quit", () => { void projects.dispose(); browser.dispose(); server.close(); });
  await win.loadURL(origin + "/app/projects");
});
