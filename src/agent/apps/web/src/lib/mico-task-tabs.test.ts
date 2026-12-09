import { expect, it } from "vitest";
import type { DevelopmentSnapshot } from "../../../../packages/contracts/src/development-projects";
import { matchesMicoTaskThread, micoProjects, micoTasks, taskProject } from "./mico-task-tabs";

it("refuses a primary-chat snapshot returned by an older API that strips task targeting", () => {
  expect(matchesMicoTaskThread({ botId: "mico", threadId: "primary" }, "mico", "task")).toBe(false);
  expect(matchesMicoTaskThread({ botId: "other", threadId: "task" }, "mico", "task")).toBe(false);
  expect(matchesMicoTaskThread({ threadId: "task" }, "mico", "task")).toBe(false);
  expect(matchesMicoTaskThread({ botId: "mico", threadId: "task" }, "mico", "task")).toBe(true);
});

it("keeps task ownership on the original Mico when a project's default Mico changes", () => {
  const snapshot = {
    projects: [{ id: "repo", micoId: "other", archived: false }],
    tasks: [
      { id: "task", projectId: "repo", micoId: "original" },
      { id: "other-task", projectId: "repo", micoId: "other" },
    ],
  } as DevelopmentSnapshot;
  expect(micoTasks(snapshot, "original").map((task) => task.id)).toEqual(["task"]);
  expect(micoProjects(snapshot, "original")).toEqual([]);
  expect(taskProject(micoTasks(snapshot, "original")[0], snapshot.projects)?.id).toBe("repo");
});
it("does not expose another Mico's tasks or archived projects as new task destinations", () => {
  const snapshot = {
    projects: [
      { id: "a", micoId: "mico", archived: false },
      { id: "b", micoId: "mico", archived: true },
      { id: "c", micoId: "other", archived: false },
    ],
    tasks: [
      { id: "a", micoId: "mico", archived: true },
      { id: "b", micoId: "other" },
      { id: "legacy" },
    ],
  } as DevelopmentSnapshot;
  expect(micoProjects(snapshot, "mico").map((project) => project.id)).toEqual(["a"]);
  expect(micoTasks(snapshot, "mico").map((task) => task.id)).toEqual(["a"]);
  expect(micoTasks(null, "mico")).toEqual([]);
});
