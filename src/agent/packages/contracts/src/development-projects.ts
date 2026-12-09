/**
 * Project / board-card / conversation separation adapted from OpenBOT
 * src/shared/projects.ts and src/shared/sessions.ts, revision b544cb743986193fdc3d234ae66c8e44ef68fc00.
 * Copyright (c) 2026 OpenBOT contributors. MIT; see licenses/OpenBOT-MIT.txt.
 */
import type { ProjectRunState } from "../../../../contracts/project-runner.js";

export type DevelopmentEngine = "codex" | "claude";
export type DevelopmentTaskStatus = "todo" | "doing" | "review" | "done";
export type DevelopmentRunStatus = "idle" | "running" | "completed" | "failed" | "stopped";

export interface DevelopmentAgent {
  id: string;
  name: string;
  engine: DevelopmentEngine;
  model?: string;
  instructions: string;
}
export interface DevelopmentMico {
  color?: string;
  id: string;
  name: string;
  modelProvider: string | null;
  modelId: string | null;
  agentEngine?: string;
}
export interface DevelopmentProject {
  micoId?: string;
  id: string;
  name: string;
  path: string;
  instructions: string;
  agentIds: string[];
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface DevelopmentMessage {
  id: string;
  role: "user" | "assistant" | "activity";
  text: string;
  createdAt: string;
}
export interface DevelopmentTask {
  forkedFromTaskId?: string;
  micoId?: string;
  threadId?: string;
  id: string;
  projectId: string;
  title: string;
  notes: string;
  agentId: string;
  status: DevelopmentTaskStatus;
  archived: boolean;
  messages: DevelopmentMessage[];
  workspace?: {
    root: string;
    cwd: string;
    branch: string;
    baseCommit: string | null;
    sourceDirty: boolean;
    servicesPreparedFingerprint?: string;
  };
  run: {
    status: DevelopmentRunStatus;
    background?: boolean;
    error?: string;
    startedAt?: string;
    completedAt?: string;
  };
  createdAt: string;
  updatedAt: string;
}
export interface DevelopmentSnapshot {
  version: 1;
  revision: number;
  agents: DevelopmentAgent[];
  projects: DevelopmentProject[];
  tasks: DevelopmentTask[];
}
export interface DevelopmentChange {
  path: string;
  kind: "added" | "modified" | "deleted";
  diff: string;
}
export interface DevelopmentReview {
  fingerprint: string;
  changes: DevelopmentChange[];
  conflicts: string[];
  truncated: boolean;
}
export interface DevelopmentTaskMessage {
  queueOnlyWhenIdle?: boolean;
  taskId: string;
  text: string;
  clientNonce?: string;
  artifactIds?: string[];
  replyToMessageId?: string;
  replyQuote?: string;
}
export interface DevelopmentProjectsBridge {
  state(): Promise<DevelopmentSnapshot>;
  micos(): Promise<DevelopmentMico[]>;
  engines(): Promise<Array<{ id: DevelopmentEngine; available: boolean }>>;
  chooseDirectory(): Promise<string | null>;
  createProject(input: {
    name: string;
    micoId?: string;
    path?: string;
    instructions?: string;
  }): Promise<DevelopmentSnapshot>;
  updateProject(input: {
    id: string;
    micoId?: string;
    name?: string;
    instructions?: string;
    archived?: boolean;
  }): Promise<DevelopmentSnapshot>;
  saveAgent(input: {
    id?: string;
    name: string;
    engine: DevelopmentEngine;
    model?: string;
    instructions: string;
  }): Promise<DevelopmentSnapshot>;
  createTask(input: {
    sourceTaskId?: string;
    projectId: string;
    title: string;
    notes?: string;
    agentId: string;
  }): Promise<DevelopmentSnapshot>;
  updateTask(input: {
    id: string;
    title?: string;
    notes?: string;
    agentId?: string;
    status?: DevelopmentTaskStatus;
    archived?: boolean;
  }): Promise<DevelopmentSnapshot>;
  send(input: DevelopmentTaskMessage): Promise<DevelopmentSnapshot>;
  prepare(taskId: string): Promise<DevelopmentSnapshot>;
  stop(taskId: string): Promise<DevelopmentSnapshot>;
  review(taskId: string): Promise<DevelopmentReview>;
  integrate(input: { taskId: string; fingerprint: string }): Promise<DevelopmentReview>;
  services(input: {
    taskId: string;
    action: "state" | "play" | "stop";
    profile?: string;
  }): Promise<ProjectRunState>;
  reveal(taskId: string): Promise<void>;
}
