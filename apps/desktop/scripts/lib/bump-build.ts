import { open, readFile, rename, rm } from "node:fs/promises";

async function nextBuild(file: string) {
  const release: { buildNumber: number } = JSON.parse(await readFile(file, "utf8"));
  const current = release.buildNumber;
  if (!Number.isSafeInteger(current) || current < 1 || !Number.isSafeInteger(current + 1))
    throw new Error("Invalid desktop build number");
  return { ...release, buildNumber: current + 1 };
}

export async function bumpBuild(file: string, dryRun: boolean) {
  if (dryRun) return nextBuild(file);
  // Claim the pending file before reading the number. A successful rename
  // releases the lock, so only clean up on failure while we still own it.
  const pending = file + ".pending";
  const handle = await open(pending, "wx");
  try {
    let next;
    try {
      next = await nextBuild(file);
      await handle.writeFile(JSON.stringify(next, null, 2) + "\n");
    } finally {
      await handle.close();
    }
    await rename(pending, file);
    return next;
  } catch (err) {
    await rm(pending, { force: true });
    throw err;
  }
}
