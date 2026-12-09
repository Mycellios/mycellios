import { mkdir, mkdtemp, writeFile, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

test("branches a Mico, edits a durable queue, shares the actual browser and simplifies long replies", async () => {
  test.setTimeout(180000);
  const output = path.resolve("outputs/conversation-workflow-e2e", String(Date.now()));
  await mkdir(output, { recursive: true });
  const data = await mkdtemp(path.join(tmpdir(), "mc-conversation-"));
  await mkdir(path.join(data, "documents"));
  const { build } = await import("esbuild"),
    { workspaceAliases } = await import("../scripts/workspace-aliases.mjs");
  await build({
    entryPoints: [path.resolve("apps/desktop/e2e/mico-tabs.fixture.ts")],
    outfile: path.join(output, "fixture.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    alias: await workspaceAliases(process.cwd()),
    external: ["electron", "koffi"],
    banner: {
      js: 'import {createRequire} from "node:module"; const require=createRequire(import.meta.url);',
    },
  });
  for (const file of ["preload.cjs", "project-browser-preload.cjs"])
    await copyFile(path.resolve("apps/desktop/src", file), path.join(output, file));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    args: [path.join(output, "fixture.mjs")],
    env: {
      ...env,
      MYCELLIOS_PROJECT_FIXTURE_DATA: data,
      MYCELLIOS_PROJECT_FIXTURE_ASSETS: path.resolve("apps/web/dist"),
      MYCELLIOS_PROJECT_FIXTURE_NODE: process.execPath,
    },
  });
  console.log("Conversation workflow evidence:", output);
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    const proof = () =>
      page.request.get(new URL("/fixture-proof", page.url()).href).then((r) => r.json());
    await expect(page.getByTestId("mico-task-tabs")).toBeVisible();
    await page.getByTestId("message-bot-bubble").first().hover();
    await page
      .getByTestId("message-hover-actions")
      .first()
      .getByRole("button", { name: "Más", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Continuar en otra tarea", exact: true }).click();
    await expect(page.getByTestId("mico-task-workspace")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Ver conversación original", exact: true }),
    ).toBeVisible();
    expect((await proof()).messages["main-thread"]).toHaveLength(1);
    const composer = page.getByRole("combobox", { name: /Developer/ });
    await composer.fill("Hold for queue test");
    await page.getByRole("button", { name: "Enviar", exact: true }).click();
    await expect
      .poll(async () =>
        Object.values((await proof()).messages)
          .flat()
          .some((row: any) => row.role === "user" && row.blocks[0].text === "Hold for queue test"),
      )
      .toBe(true);
    await composer.fill("Second draft");
    await page.getByRole("button", { name: "Enviar", exact: true }).click();
    const queue = page.getByLabel("Cola de mensajes", { exact: true });
    await expect(queue).toBeVisible();
    await queue.getByRole("button", { name: "Editar", exact: true }).click();
    await queue.getByLabel("Editar mensaje pendiente", { exact: true }).fill("Second saved");
    await expect(queue.getByLabel("Editar mensaje pendiente", { exact: true })).toHaveValue(
      "Second saved",
    );
    await queue.getByRole("button", { name: "Guardar", exact: true }).click();
    await composer.fill("Remove me");
    await page.getByRole("button", { name: "Enviar", exact: true }).click();
    await queue
      .getByRole("listitem")
      .filter({ hasText: "Remove me" })
      .getByRole("button", { name: "Quitar", exact: true })
      .click();
    await queue.getByRole("button", { name: "Pausar", exact: true }).click();
    await page.screenshot({ path: path.join(output, "queue-desktop.png") });
    await page.reload();
    await expect(queue.getByText("Second saved", { exact: true })).toBeVisible();
    await queue.getByRole("button", { name: "Reanudar", exact: true }).click();
    await page.request.get(new URL("/fixture-release", page.url()).href);
    await expect(page.getByText("Completed: Second saved", { exact: true })).toBeVisible({
      timeout: 30000,
    });
    expect(JSON.stringify((await proof()).messages)).not.toContain("Second draft");
    expect(JSON.stringify((await proof()).messages)).not.toContain("Remove me");
    const browser = page.getByRole("complementary", {
      name: "Navegador del proyecto",
      exact: true,
    });
    await browser.getByRole("button", { name: "Iniciar", exact: true }).click();
    await expect(browser.getByLabel("Dirección de la vista previa", { exact: true })).toHaveValue(
      /127\.0\.0\.1:/,
      { timeout: 30000 },
    );
    const operate = (command: unknown) =>
      page.request
        .post(new URL("/fixture-browser", page.url()).href, { data: command })
        .then((r) => r.json());
    let snap: any;
    await expect
      .poll(
        async () => {
          snap = await operate({ command: "snapshot" });
          return snap.ok;
        },
        { timeout: 15000, message: "Read the same native page after it finishes opening" },
      )
      .toBe(true);
    const input = snap.elements.find((row: any) => row.name === "Project title");
    expect(input).toBeTruthy();
    snap = await operate({
      command: "act",
      actions: [{ kind: "fill", ref: input.ref, text: "Edited in the shared page" }],
    });
    expect(snap.ok).toBe(true);
    snap = await operate({
      command: "act",
      actions: [
        { kind: "click", ref: snap.elements.find((row: any) => row.name === "Save project").ref },
      ],
    });
    expect(snap.ok).toBe(true);
    expect(snap.tree).toContain("Saved by Mico");
    expect(
      await app.evaluate(async ({ webContents }) => {
        const preview = webContents
          .getAllWebContents()
          .find((wc) => wc.getURL().startsWith("http://127.0.0.1:") && wc.getURL().endsWith("/"))!;
        return preview.executeJavaScript(
          '({value:document.querySelector("input").value,bridge:Boolean(window.rakazoDesktop)})',
        );
      }),
    ).toEqual({ value: "Edited in the shared page", bridge: false });
    await page.screenshot({ path: path.join(output, "shared-browser.png") });
    const nativeCapture=await app.evaluate(async({webContents})=>{
      const preview=webContents.getAllWebContents().find((wc)=>wc.getURL().startsWith("http://127.0.0.1:")&&wc.getURL().endsWith("/"))!;
      return (await preview.capturePage()).toPNG().toString("base64");
    });
    await writeFile(path.join(output,"shared-native-page.png"),Buffer.from(nativeCapture,"base64"));
    await browser.getByRole("button", { name: "Detener", exact: true }).click();
    await expect
      .poll(async () => {
        try {
          return (await page.request.get((await proof()).previewUrl, { timeout: 1000 })).ok();
        } catch {
          return false;
        }
      })
      .toBe(false);
    await page.request.get(new URL("/fixture-long", page.url()).href);
    await page.getByRole("tab", { name: "Principal", exact: true }).click();
    // The isolated fixture keeps SSE quiet; reload loads its newly stored historical reply.
    await page.reload();
    await expect(page.getByTestId("concise-message")).toBeVisible();
    await expect(page.getByTestId("concise-message")).not.toHaveAttribute("open", "");
    await page.screenshot({ path: path.join(output, "simple-messages.png") });
    await page.getByTestId("concise-message").locator("summary").click();
    await expect(page.getByTestId("concise-message")).toHaveAttribute("open", "");
    await page.getByTestId("concise-message").locator("summary").click();
    await page.setViewportSize({ width: 520, height: 850 });
    await page.screenshot({ path: path.join(output, "simple-messages-narrow.png") });
    expect(await page.locator("body").evaluate((el) => el.scrollWidth <= innerWidth)).toBe(true);
    await writeFile(
      path.join(output, "acceptance.json"),
      JSON.stringify(
        {
          branchWithoutExecution: true,
          mainPreserved: true,
          queueEditRemovePauseRestart: true,
          sameBrowser: true,
          previewIsolated: true,
          servicesStopped: true,
          longMessagesDisclosed: true,
          productionTouched: false,
        },
        null,
        2,
      ),
    );
  } catch (error) {
    const page = app.windows()[0];
    if (page) {
      await page.screenshot({ path: path.join(output, "failure.png") }).catch(() => {});
      await writeFile(
        path.join(output, "failure.txt"),
        await page
          .locator("body")
          .innerText()
          .catch(() => ""),
      );
      console.log(
        JSON.stringify(
          await page.request
            .get(new URL("/fixture-proof", page.url()).href)
            .then((r) => r.json())
            .catch(() => ({})),
        ),
      );
    }
    throw error;
  } finally {
    await app.close();
  }
});
