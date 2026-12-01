import { expect, test } from "bun:test";
import { file, write } from "bun";
import { eq } from "drizzle-orm";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artifacts, files, workspaces } from "@kipivo/db/schema";
import { localFsStorage } from "../src/storage/adapter";
import { purgeExpiredFiles } from "../src/storage/maintenance";
import { harness, scenario, waitFor } from "./harness";

test("maintenance removes expired files and retries failed storage deletes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kipivo-expiry-"));
  const local = localFsStorage(directory);
  const unavailableKey = Bun.randomUUIDv7();
  let unavailable = true;
  const adapter = {
    ...local,
    async delete(key: string) {
      if (unavailable && key === unavailableKey) throw new Error("Storage unavailable");
      await local.delete(key);
    },
  };
  const app = await harness({ storage: { adapter } });
  try {
    const actor = await scenario(app.url);
    const run = await actor.create();
    const [space] = await app.db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, actor.workspace.id));
    const attachment = (expiresAt: Date | null, id = Bun.randomUUIDv7()) => ({
      id,
      storageKey: id,
      workspaceId: actor.workspace.id,
      uploaderId: space!.ownerId,
      filename: "fixture.txt",
      mimeType: "text/plain" as const,
      sizeBytes: 7,
      sha256: "fixture",
      kind: "attachment" as const,
      expiresAt,
    });
    const future = new Date(Date.now() + 60 * 60_000);
    const expired = new Date(Date.now() - 60_000);
    const keep = [attachment(future), attachment(null)];
    const expiredArtifact = {
      ...attachment(expired),
      kind: "artifact_blob" as const,
      runId: run.id,
      artifactKind: "diff" as const,
    };
    const retry = attachment(expired, unavailableKey);
    const rows = [...keep, expiredArtifact, retry];
    for (const { storageKey } of rows) await write(join(directory, storageKey), "fixture");
    await app.db.transaction(async (tx) => {
      await tx.insert(files).values(rows);
      await tx
        .insert(artifacts)
        .values({ runId: run.id, kind: "diff", content: "summary", fileId: expiredArtifact.id });
    });

    const [retained] = await waitFor(
      () => app.db.select().from(files).where(eq(files.id, retry.id)),
      (rows) => !!rows[0]?.purgeRetryAt,
      "retry eligibility after storage failure",
    );
    expect((await app.db.select({ id: files.id }).from(files)).map((row) => row.id).sort()).toEqual(
      [...keep.map((row) => row.id), retry.id].sort(),
    );
    expect(await app.db.select().from(artifacts)).toEqual([
      { runId: run.id, kind: "diff", content: "summary", fileId: null, truncated: false },
    ]);
    expect(await file(join(directory, expiredArtifact.storageKey)).exists()).toBe(false);
    expect(await file(join(directory, retry.storageKey)).exists()).toBe(true);
    for (const { storageKey } of keep)
      expect(await file(join(directory, storageKey)).exists()).toBe(true);

    unavailable = false;
    await waitFor(
      async () => {
        await purgeExpiredFiles(app.db, adapter, retained!.purgeRetryAt!);
        return app.db.select().from(files).where(eq(files.id, retry.id));
      },
      (rows) => !rows.length,
      "file removal after retry",
    );
    expect(await file(join(directory, retry.storageKey)).exists()).toBe(false);
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});
