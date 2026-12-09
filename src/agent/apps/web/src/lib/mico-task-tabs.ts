import type {
  DevelopmentProject,
  DevelopmentSnapshot,
  DevelopmentTask,
} from "../../../../packages/contracts/src/development-projects";

/** An older API may strip unknown fields: never accept its primary-chat response. */
export function matchesMicoTaskThread(
  value: { threadId: string; botId?: string },
  botId: string,
  threadId: string,
) {
  return value.threadId === threadId && value.botId === botId;
}

export function micoTasks(snapshot: DevelopmentSnapshot | null, botId: string) {
  return (snapshot?.tasks ?? []).filter((task) => task.micoId === botId);
}

export function micoProjects(snapshot: DevelopmentSnapshot | null, botId: string) {
  return (snapshot?.projects ?? []).filter(
    (project) => !project.archived && project.micoId === botId,
  );
}

/** Only ids and tab visibility live here; conversations remain in their owned storage. */
export function taskTabsKey(owner: string, space: string | null, botId: string) {
  return `mycellios:mico-tabs:1:${JSON.stringify([location.origin, owner, space, botId])}`;
}

export function readClosedTaskTabs(key: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(value)
      ? value.filter((id): id is string => typeof id === "string").slice(0, 1000)
      : [];
  } catch {
    return [];
  }
}

export function taskProject(task: DevelopmentTask | undefined, projects: DevelopmentProject[]) {
  return projects.find((project) => project.id === task?.projectId);
}
