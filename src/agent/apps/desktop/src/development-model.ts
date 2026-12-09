import { findNativeCommand, NativeAgentProcess } from "@rakazo/adapters/native-agent-process";
import type { DevelopmentEngine } from "../../../packages/contracts/src/development-projects.js";

/** A project-local default from the CLI catalog; successful inference still verifies access. */
export async function defaultDevelopmentModel(engine: DevelopmentEngine, cwd: string) {
  if (engine !== "codex") return undefined;
  const command = findNativeCommand(engine);
  if (!command) return undefined;
  const process = new NativeAgentProcess(
    command,
    ["app-server"],
    cwd,
    () => {},
    () => {},
  );
  try {
    await process.request(
      "initialize",
      { clientInfo: { name: "mycellios-development", title: "Mycellios", version: "1" } },
      5000,
    );
    process.send({ method: "initialized", params: {} });
    const catalog = await process.request<{
      data?: Array<{ model?: string; isDefault?: boolean }>;
    }>("model/list", {}, 5000);
    const model = catalog.data?.find((model) => model.isDefault)?.model;
    return typeof model === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(model)
      ? model
      : undefined;
  } catch {
    return undefined;
  } finally {
    await process.stop();
  }
}
