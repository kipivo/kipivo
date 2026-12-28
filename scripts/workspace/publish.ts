import { lstat, mkdir, rename, rm } from "node:fs/promises";
import { basename, join } from "node:path";

async function existing(file: string) {
  try {
    return await lstat(file);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

// Staging and destination share a filesystem. The exclusive backup directory
// serializes publishers. Never discard a backup when rollback itself fails.
export async function publishOutputs({
  stage,
  destination,
  names,
}: {
  stage: string;
  destination: string;
  names: readonly string[];
}) {
  if (
    !names.length ||
    new Set(names).size !== names.length ||
    names.some((name) => !name || basename(name) !== name || name.startsWith("."))
  ) {
    throw new Error("Expected distinct product names");
  }
  const backup = join(destination, ".publishing");
  await mkdir(backup, { mode: 0o700 });
  const undo: (() => Promise<void>)[] = [];
  async function move(from: string, to: string) {
    await rename(from, to);
    undo.push(() => rename(to, from));
  }
  try {
    for (const name of names) {
      const current = join(destination, name);
      const next = join(stage, name);
      const previous = await existing(current);
      if (previous) {
        const replacement = await lstat(next);
        if (
          !(previous.isFile() && replacement.isFile()) &&
          !(previous.isDirectory() && replacement.isDirectory())
        ) {
          throw new Error("Unexpected product type for " + name);
        }
        await move(current, join(backup, name));
      }
      await move(next, current);
    }
  } catch (failure) {
    try {
      for (const restore of undo.reverse()) await restore();
    } catch (rollback) {
      throw new AggregateError(
        [failure, rollback],
        "Publication failed. Retained previous outputs in " + backup,
      );
    }
    await rm(backup, { recursive: true });
    throw failure;
  }
  await rm(backup, { recursive: true });
}
