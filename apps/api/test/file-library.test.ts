import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { files, messages, tasks } from "@kipivo/db/schema";
import { purgeExpiredFiles } from "../src/storage/maintenance";
import type { StorageAdapter } from "../src/storage/adapter";
import { harness, login, scenario, waitFor } from "./harness";

test("file library pagination is workspace-scoped and object deletion precedes reference cleanup", async () => {
  let fail = true;
  const stored = new Set<string>();
  let observe: (id: string) => Promise<void> = async () => {};
  const storage: StorageAdapter = {
    put: async (key) => {
      stored.add(key);
    },
    stream: () => new Response("fixture").body!,
    delete: async (id) => {
      await observe(id);
      if (fail) throw new Error("fixture storage failure");
      stored.delete(id);
    },
  };
  const app = await harness({ storage: { adapter: storage } });
  try {
    const owner = await scenario(app.url);
    const other = await login(app.url);
    const { id: workspaceId } = owner.workspace;
    const upload = async (name: string) => {
      const result = await fetch(new URL(`/api/files/${workspaceId}`, app.url), {
        method: "POST",
        body: "fixture",
        headers: {
          cookie: owner.cookie,
          "content-type": "text/plain",
          "x-kipivo-filename": name,
        },
      });
      expect(result.status).toBe(201);
      return (await result.json()).id as string;
    };
    const first = await upload("first.txt");
    const second = await upload("second.txt");
    const page = await owner.client.files.list({ workspaceId, kind: "attachment", limit: 1 });
    expect(page.items[0]?.id).toBe(second);
    expect(page.nextCursor).toBe(second);
    expect(
      (await owner.client.files.list({ workspaceId, cursor: page.nextCursor! })).items.map(
        ({ id }) => id,
      ),
    ).toEqual([first]);
    expect((await owner.client.files.list({ workspaceId, kind: "preview_asset" })).items).toEqual(
      [],
    );
    await expect(other.client.files.list({ workspaceId })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const input = await owner.client.tasks.create({
      projectId: owner.project.id,
      title: "Fixture",
      prompt: "Retain other files",
      fileIds: [first, second],
    });
    const bot = await owner.client.bots.create({
      workspaceId,
      name: "Test bot",
      defaultExecutor: "mock",
      defaultProjectId: owner.project.id,
      rolePrompt: "Use fixtures",
    });
    const sent = await owner.client.messages.send({
      botId: bot.id,
      content: "Fixture",
      fileIds: [first, second],
      dispatch: false,
    });
    observe = async (id) => {
      expect((await app.db.select().from(files).where(eq(files.id, id)))[0]).toBeDefined();
      expect(
        (await app.db.select().from(tasks).where(eq(tasks.id, input.id)))[0]?.fileIds,
      ).toContain(id);
    };
    await expect(other.client.files.delete({ workspaceId, fileId: first })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(owner.client.files.delete({ workspaceId, fileId: first })).rejects.toMatchObject({
      code: "BAD_GATEWAY",
    });
    const [failed] = await app.db.select().from(files).where(eq(files.id, first));
    expect(failed?.purgeRetryAt).toBeInstanceOf(Date);
    expect(stored.has(first)).toBe(true);
    expect(
      (await app.db.select().from(messages).where(eq(messages.id, sent.message.id)))[0]?.fileIds,
    ).toContain(first);
    fail = false;
    const retryAt = new Date(Date.now() + 6 * 60_000);
    // A scheduled sweep can hold the advisory lock when the test runs the retry.
    await waitFor(
      async () => {
        await purgeExpiredFiles(app.db, storage, retryAt);
        return stored.has(first);
      },
      (present) => !present,
      "file purge retry",
    );
    expect(stored.has(first)).toBe(false);
    expect(await app.db.select().from(files).where(eq(files.id, first))).toEqual([]);
    expect((await app.db.select().from(tasks).where(eq(tasks.id, input.id)))[0]?.fileIds).toEqual([
      second,
    ]);
    expect(
      (await app.db.select().from(messages).where(eq(messages.id, sent.message.id)))[0]?.fileIds,
    ).toEqual([second]);
    await owner.client.files.delete({ workspaceId, fileId: second });
    expect(stored.size).toBe(0);
  } finally {
    await app.close();
  }
});
