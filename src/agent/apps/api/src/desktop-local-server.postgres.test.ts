import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { JobPublisher } from "@rakazo/adapter-kit";
import { listAgentSkillRecords } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { buildSkillMd } from "@rakazo/core";
import { describeRowSecurity, runAsSystem, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAgentSkillsService } from "./agent-skills.js";
import { freeLocalPort, startDesktopLocalServer } from "./desktop-local-server.js";
import { resolveThreadTarget, sendThreadMessage } from "./thread-target.js";
import { randomUUID } from "node:crypto";
import { createTaskControls } from "./task-controls.js";
import { branchConversation } from "./conversation-branch.js";
import { createThreadMessage } from "@rakazo/db";

const local = process.env.VERIFY_DESKTOP_LOCAL === "1" ? describe.sequential : describe.skip;
local("desktop local database lifecycle", () => {
  let root: string;
  let handles: Awaited<ReturnType<typeof startDesktopLocalServer>>;
  const initialEnv = { ...process.env };
  const actor: Actor = {
    spaceId: "desktop-space",
    userId: "desktop-user",
    email: "fixture@example.test",
    isDeploymentOwner: true,
  };
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "rakazo-desktop-postgres-"));
    const webRoot = join(root, "web");
    await mkdir(webRoot);
    await writeFile(join(webRoot, "index.html"), "<!doctype html><title>Local fixture</title>");
    const schemaRoot = resolve(
      fileURLToPath(new URL("../../../packages/db/prisma", import.meta.url)),
    );
    // Empty, uncommitted folders are not migration artifacts. Never alter another task's source.
    const fixtureMigrations = join(root, "migrations");
    await mkdir(fixtureMigrations);
    for (const entry of await readdir(join(schemaRoot, "migrations"), { withFileTypes: true })) {
      const from = join(schemaRoot, "migrations", entry.name);
      if (!entry.isDirectory()) {
        await cp(from, join(fixtureMigrations, entry.name));
        continue;
      }
      const files = await readdir(from);
      if (!files.length) continue;
      if (!files.includes("migration.sql")) throw new Error("A nonempty migration is missing SQL");
      await mkdir(join(fixtureMigrations, entry.name));
      await cp(join(from, "migration.sql"), join(fixtureMigrations, entry.name, "migration.sql"));
    }
    await writeFile(
      join(root, "prisma.config.mjs"),
      `export default { schema: ${JSON.stringify(join(schemaRoot, "schema.prisma"))}, migrations: { path: ${JSON.stringify(fixtureMigrations)} }, datasource: { url: process.env.DATABASE_MIGRATION_URL } };`,
    );
    handles = await startDesktopLocalServer({
      dataDir: join(root, "data"),
      webRoot,
      migrationsRoot: root,
      port: await freeLocalPort(),
      token: "a".repeat(64),
      build: "fixture",
    });
    await runAsSystem("local desktop fixture", async () => {
      const db = handles.prisma;
      await db.organization.create({
        data: {
          id: "desktop-org",
          name: "Fixture",
          slug: "desktop-fixture",
          createdAt: new Date(),
        },
      });
      await db.user.create({
        data: { id: actor.userId, email: actor.email, name: "Fixture", emailVerified: true },
      });
      await db.space.create({
        data: { id: actor.spaceId, name: "Fixture", organizationId: "desktop-org" },
      });
      await db.bot.createMany({
        data: ["agent-a", "agent-b"].map((id) => ({
          id,
          spaceId: actor.spaceId,
          userId: actor.userId,
          name: id,
          color: "forest",
        })),
      });
      await db.chatGroup.create({
        data: {
          id: "desktop-group",
          spaceId: actor.spaceId,
          userId: actor.userId,
          name: "Fixture",
          members: { create: [{ botId: "agent-a" }, { botId: "agent-b" }] },
        },
      });
      await db.thread.create({
        data: {
          id: "desktop-thread",
          spaceId: actor.spaceId,
          userId: actor.userId,
          groupId: "desktop-group",
        },
      });
    });
  }, 180000);
  it("keeps Mico task conversations independent on the real local database",async()=>{
    await runAsTenant(actor,async()=>{
      const db=handles.prisma;
      const primary=await db.thread.create({data:{spaceId:actor.spaceId,userId:actor.userId,botId:"agent-a"}});
      const projectKey=randomUUID();
      const one=await db.thread.create({data:{spaceId:actor.spaceId,userId:actor.userId,taskBotId:"agent-a",projectKey,taskKey:randomUUID(),title:"First task"}});
      const two=await db.thread.create({data:{spaceId:actor.spaceId,userId:actor.userId,taskBotId:"agent-a",projectKey,taskKey:randomUUID(),title:"Second task"}});
      const before=await db.bot.findUniqueOrThrow({where:{id:"agent-a"}});
      const target=await resolveThreadTarget(db,actor,{botId:"agent-a",taskThreadId:one.id});
      const sent=await sendThreadMessage({prisma:db,events:{notify:vi.fn(async()=>{})}as never,jobs:{enqueue:vi.fn(async()=>{})}as never},actor,target,{text:"Modify only the first task",taskInstructions:"Use this task's isolated working directory.",clientNonce:randomUUID()});
      expect(await db.message.count({where:{threadId:primary.id}})).toBe(0);
      expect(await db.message.count({where:{threadId:two.id}})).toBe(0);
      expect(await db.message.count({where:{threadId:one.id,role:"user"}})).toBe(1);
      const run=await db.run.findUniqueOrThrow({where:{id:sent.runId},include:{task:true}});
      expect(run.botId).toBe("agent-a");expect(run.threadId).toBe(one.id);expect(run.task.prompt).toContain("isolated working directory");
      const message=await db.message.findFirstOrThrow({where:{threadId:one.id,role:"user"}});expect(JSON.stringify(message.blocks)).not.toContain("isolated working directory");
      await expect(resolveThreadTarget(db,actor,{botId:"agent-b",taskThreadId:one.id})).rejects.toThrow();
      const after=await db.bot.findUniqueOrThrow({where:{id:"agent-a"}});expect([after.modelId,after.modelProvider,after.instructions]).toEqual([before.modelId,before.modelProvider,before.instructions]);
    });
  },30000);

  it("branches encrypted owned history atomically without copying runs or approval cards", async () => {
    await runAsTenant(actor, async () => {
      const db=handles.prisma, projectKey=randomUUID();
      await db.thread.create({data:{spaceId:actor.spaceId,userId:actor.userId,botId:"agent-b"}});
      const source=await db.thread.create({data:{spaceId:actor.spaceId,userId:actor.userId,taskBotId:"agent-b",projectKey,taskKey:randomUUID(),title:"Source"}});
      const target=await resolveThreadTarget(db,actor,{botId:"agent-b",taskThreadId:source.id});
      const deps={prisma:db,events:{notify:vi.fn(async()=>{})}as never,jobs:{enqueue:vi.fn(async()=>{})}as never};
      const sent=await sendThreadMessage(deps,actor,target,{text:"A private project request",clientNonce:randomUUID()});
      const user=await db.message.findFirstOrThrow({where:{threadId:source.id,role:"user"}});
      await db.run.update({where:{id:sent.runId},data:{status:"completed",completedAt:new Date()}});
      const artifact=await db.artifact.create({data:{spaceId:actor.spaceId,userId:actor.userId,botId:"agent-b",name:"fixture.txt",mimeType:"text/plain",size:1,hash:"a".repeat(64),storageKey:"branch-fixture"}});
      const file={kind:"file"as const,artifactId:artifact.id,mimeType:"text/plain",name:"fixture.txt",size:1};
      const reply=await createThreadMessage(db,{threadId:source.id,role:"bot",botId:"agent-b",runId:sent.runId,replyToMessageId:user.id,blocks:[{kind:"text",text:"The change is ready."},file,{kind:"ask",text:"Sensitive approval",status:"pending",approvalEffectId:"must-not-copy"}]});
      const input={botId:"agent-b",taskThreadId:source.id,messageId:reply.id,projectKey,taskKey:randomUUID(),title:"Branched task"};
      const [branch,concurrent]=await Promise.all([branchConversation(db,actor,input),branchConversation(db,actor,input)]);
      expect(concurrent).toEqual(branch);
      expect(await branchConversation(db,actor,input)).toEqual(branch);
      const messages=await db.message.findMany({where:{threadId:branch.threadId},orderBy:{seq:"asc"}});
      expect(messages).toHaveLength(3);expect(messages[0]!.id).not.toBe(user.id);expect(messages[1]!.replyToMessageId).toBe(messages[0]!.id);
      expect(messages[1]!.blocks).toEqual([{kind:"text",text:"The change is ready."},file]);expect(messages.every((m)=>!m.runId&&!m.clientNonce)).toBe(true);
      expect(await db.run.count({where:{threadId:branch.threadId}})).toBe(0);expect(await db.message.count({where:{threadId:source.id}})).toBe(2);
      const raw=await db.$queryRaw<Array<{blocks:unknown}>>`SELECT blocks FROM messages WHERE id=${messages[0]!.id}`;
      expect(JSON.stringify(raw)).not.toContain("A private project request");
      await expect(branchConversation(db,actor,{...input,botId:"agent-a"})).rejects.toThrow();
      await expect(branchConversation(db,actor,{...input,messageId:user.id,taskKey:randomUUID()})).rejects.toThrow("completed Mico reply");
      await db.artifact.delete({where:{id:artifact.id}});
      await expect(branchConversation(db,actor,{...input,taskKey:randomUUID()})).rejects.toThrow("attachment is no longer available");
      await sendThreadMessage(deps,actor,target,{text:"Another turn",clientNonce:randomUUID()});
      await expect(branchConversation(db,actor,{...input,taskKey:randomUUID()})).rejects.toThrow("finishes");
      const count=await db.message.count({where:{threadId:source.id}});
      await expect(sendThreadMessage(deps,actor,target,{text:"Wait, do not steer",clientNonce:randomUUID(),queueOnlyWhenIdle:true})).rejects.toThrow("MICO_QUEUE_BUSY");
      expect(await db.message.count({where:{threadId:source.id}})).toBe(count);
    });
  },30000);
  afterAll(async () => {
    await handles?.close();
    for (const key of Object.keys(process.env)) if (!(key in initialEnv)) delete process.env[key];
    Object.assign(process.env, initialEnv);
    if (root) await rm(root, { recursive: true, force: true });
  }, 30000);
  it("serves a local app with a database login that cannot bypass tenant policies", async () => {
    expect((await fetch(`${handles.origin}/ready`)).status).toBe(200);
    expect(await (await fetch(handles.origin)).text()).toContain("Local fixture");
    await expect(describeRowSecurity(handles.prisma)).resolves.toMatchObject({ enforced: true });
  });
  it("refuses to open a second server over a live profile", async () => {
    await expect(
      startDesktopLocalServer({
        dataDir: join(root, "data"),
        webRoot: join(root, "web"),
        migrationsRoot: root,
        port: await freeLocalPort(),
        token: "a".repeat(64),
        build: "fixture",
      }),
    ).rejects.toThrow("already running");
    expect((await fetch(`${handles.origin}/ready`)).status).toBe(200);
  });
  it("snapshots library updates, rejects stale edits and restores without changing a pinned agent", async () =>
    runAsTenant(actor, async () => {
      const service = createAgentSkillsService(handles.prisma);
      const first = await service.create(actor, {
        name: "Review",
        description: "Review code",
        body: "Original recipe",
      });
      expect(first.revision).toBe(1);
      await service.pin(actor, { botId: "agent-a", skillId: first.id, revision: 1 });
      const second = await service.update(actor, {
        skillId: first.id,
        expectedRevision: 1,
        body: "Updated recipe",
      });
      expect(second.revision).toBe(2);
      expect(
        (await listAgentSkillRecords(handles.prisma, { ...actor, botId: "agent-a" })).find(
          (skill) => skill.id === first.id,
        )?.content,
      ).toBe(first.content);
      await expect(
        service.update(actor, { skillId: first.id, expectedRevision: 1, body: "Stale" }),
      ).rejects.toThrow("changed");
      const restored = await service.restore(actor, {
        skillId: first.id,
        revision: 1,
        expectedRevision: 2,
      });
      expect(restored.revision).toBe(3);
      expect(restored.content).toBe(first.content);
      const pin = await handles.prisma.botSkillPin.findFirst({
        where: { botId: "agent-a", skillId: first.id },
        include: { version: true },
      });
      expect(pin?.revision).toBe(1);
      expect(pin?.version.content).toBe(first.content);
      await expect(
        handles.prisma.agentSkillRevision.updateMany({
          where: { skillId: first.id, revision: 1 },
          data: { content: "tampered" },
        }),
      ).rejects.toThrow();
      expect(
        (await service.history(actor, { skillId: first.id })).map((row) => row.revision),
      ).toEqual([3, 2, 1]);
      await expect(
        runAsTenant({ spaceId: "other-space", userId: "other-user" }, () =>
          service.history(
            { ...actor, spaceId: "other-space", userId: "other-user" },
            { skillId: first.id },
          ),
        ),
      ).rejects.toThrow();
    }));
  it("also snapshots old-writer updates that omit the new revision column", async () =>
    runAsTenant(actor, async () => {
      const skill = await handles.prisma.agentSkill.create({
        data: {
          spaceId: actor.spaceId,
          userId: actor.userId,
          name: "Old writer",
          description: "Fixture",
          content: buildSkillMd({ name: "Old writer", description: "Fixture", body: "before" }),
        },
      });
      await handles.prisma.agentSkill.update({
        where: { id: skill.id },
        data: {
          content: buildSkillMd({ name: "Old writer", description: "Fixture", body: "after" }),
        },
      });
      expect(await handles.prisma.agentSkillRevision.count({ where: { skillId: skill.id } })).toBe(
        2,
      );
    }));
  it("reassigns a paused task without losing its original run or thread", async () =>
    runAsTenant(actor, async () => {
      const db = handles.prisma;
      const task = await db.task.create({
        data: {
          spaceId: actor.spaceId,
          userId: actor.userId,
          botId: "agent-a",
          threadId: "desktop-thread",
          prompt: "Continue fixture",
          status: "cancelled",
          paused: true,
        },
      });
      const run = await db.run.create({
        data: {
          taskId: task.id,
          spaceId: actor.spaceId,
          userId: actor.userId,
          botId: "agent-a",
          threadId: "desktop-thread",
          status: "cancelled",
          trigger: "user",
        },
      });
      const jobs = {
        enqueue: vi.fn(async () => undefined),
        cancel: vi.fn(async () => undefined),
      } as unknown as JobPublisher;
      const controls = createTaskControls({
        prisma: db,
        jobs,
        sandbox: {} as never,
        events: {} as never,
      });
      const changed = await controls.control(actor, {
        runId: run.id,
        expectedVersion: 1,
        action: "reassign",
        botId: "agent-b",
      });
      expect(changed.version).toBe(2);
      expect(changed.runId).not.toBe(run.id);
      const rows = await db.run.findMany({
        where: { taskId: task.id },
        orderBy: { createdAt: "asc" },
      });
      expect(rows).toHaveLength(2);
      expect(rows.every((row) => row.threadId === "desktop-thread")).toBe(true);
      expect(rows[0]?.botId).toBe("agent-a");
      expect(rows[1]?.botId).toBe("agent-b");
      await expect(
        controls.control(actor, {
          runId: run.id,
          expectedVersion: 1,
          action: "reassign",
          botId: "agent-a",
        }),
      ).rejects.toThrow();
    }));
  it("pauses only its task and waits for an old worker lease before resuming", async () =>
    runAsTenant(actor, async () => {
      const db = handles.prisma;
      const create = async () => {
        const task = await db.task.create({
          data: {
            spaceId: actor.spaceId,
            userId: actor.userId,
            botId: "agent-a",
            threadId: "desktop-thread",
            prompt: "Pause fixture",
            status: "queued",
          },
        });
        return db.run.create({
          data: {
            taskId: task.id,
            spaceId: actor.spaceId,
            userId: actor.userId,
            botId: "agent-a",
            threadId: "desktop-thread",
            status: "queued",
            trigger: "user",
          },
        });
      };
      const run = await create();
      const sibling = await create();
      const jobs = {
        enqueue: vi.fn(async () => undefined),
        cancel: vi.fn(async () => undefined),
      } as unknown as JobPublisher;
      const controls = createTaskControls({
        prisma: db,
        jobs,
        sandbox: {} as never,
        events: { notify: vi.fn(async () => undefined) } as never,
      });
      await db.run.update({
        where: { id: run.id },
        data: { leaseOwner: "old-worker", leaseExpiresAt: new Date(Date.now() + 60000) },
      });
      const paused = await controls.control(actor, {
        runId: run.id,
        expectedVersion: 1,
        action: "pause",
      });
      expect(paused).toMatchObject({ paused: true, version: 2 });
      expect((await db.run.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("cancelled");
      expect((await db.run.findUniqueOrThrow({ where: { id: sibling.id } })).status).toBe("queued");
      await expect(
        controls.control(actor, { runId: run.id, expectedVersion: 2, action: "resume" }),
      ).rejects.toThrow();
      await db.run.update({
        where: { id: run.id },
        data: { leaseOwner: null, leaseExpiresAt: null },
      });
      const resumed = await controls.control(actor, {
        runId: run.id,
        expectedVersion: 2,
        action: "resume",
      });
      expect(resumed).toMatchObject({ paused: false, version: 3 });
      expect(resumed.runId).not.toBe(run.id);
      expect(await db.run.count({ where: { taskId: run.taskId } })).toBe(2);
    }));
  it("reopens its database and skill history with the same private identity", async () => {
    await handles.close();
    handles = await startDesktopLocalServer({
      dataDir: join(root, "data"),
      webRoot: join(root, "web"),
      migrationsRoot: root,
      port: await freeLocalPort(),
      token: "a".repeat(64),
      build: "fixture",
    });
    expect((await fetch(`${handles.origin}/ready`)).status).toBe(200);
    expect(
      await runAsTenant(actor, () => handles.prisma.agentSkillRevision.count()),
    ).toBeGreaterThanOrEqual(3);
  });
});
