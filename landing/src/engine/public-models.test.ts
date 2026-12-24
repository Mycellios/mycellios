import { describe, expect, it } from "vitest";
import { publicModels } from "./PublicView";

describe("Engine public models", () => {
  it("prioritizes serving replicas and pipelines over pending requests", () => {
    const rows = publicModels({ requestedModels: [
      { id: "QWEN3-4B", status: "waiting_capacity" },
      { id: "whisper-small", status: "profiling" },
    ] }, [
      { id: "qwen3-4b", replicas: 1, pipelines: 0 },
      { id: "kokoro-es", replicas: 0, pipelines: 1 },
      { id: "whisper-small", replicas: 0, pipelines: 0 },
    ]);
    expect(rows.map(row => row.status)).toEqual(["active", "active", "profiling"]);
  });

  it("omits qualification, QA, random fixtures and operator-specific builds from both lists", () => {
    const ids = ["agent-credit-lab-a", "qa-qwen-embedding", "tiny-random-llamaforcausallm",
      "mycellios-qwen3-embedding-0.6b-mrpucchi", "mycellios-embedding-gpu-mrpucchi-20261020"];
    expect(publicModels({ requestedModels: ids.map(id => ({ id, status: "ready" })) },
      ids.map(id => ({ id, replicas: 1, pipelines: 0 })))).toEqual([]);
  });
});
