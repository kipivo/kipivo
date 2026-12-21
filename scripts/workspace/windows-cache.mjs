import { lstatSync, readdirSync, rmSync, statfsSync } from "node:fs";
import { join } from "node:path";

const GiB = 2 ** 30;
const reserve = 12;
const minimum = 8;
const low = 10;

function availableGiB(workspace) {
  const { bavail, bsize } = statfsSync(workspace);
  return (bavail * bsize) / GiB;
}

// Stop counting as soon as the limit is exceeded. Never follow links into other trees.
function exceedsLimit(directory, limitGiB) {
  let remaining = limitGiB * GiB;
  const pending = [directory];
  while (pending.length) {
    const parent = pending.pop();
    for (const name of readdirSync(parent)) {
      const path = join(parent, name);
      const entry = lstatSync(path);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) pending.push(path);
      if (entry.isFile()) remaining -= entry.size;
      if (remaining < 0) return true;
    }
  }
  return false;
}

function cacheDirectory(workspace, relative) {
  let path = workspace;
  for (const part of ["desktop-cache-v1", ...relative.split("/")]) {
    path = join(path, part);
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (!entry) return;
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      throw new Error("Expected an unlinked cache directory");
    }
  }
  return path;
}

export function maintainWindowsCache({
  workspace,
  environment,
  freeGiB = availableGiB,
  oversized = exceedsLimit,
  log = console.log,
}) {
  if (!["dev", "prod"].includes(environment)) throw new Error("Unknown desktop environment");
  let free = freeGiB(workspace);
  log(`Windows cache volume: ${free.toFixed(2)} GiB free`);
  if (free >= reserve) return;

  const dev = "target/dev/release";
  const prod = "target/release";
  const [active, inactive] = environment === "dev" ? [dev, prod] : [prod, dev];
  // A warm checkout uses ~1.4 GiB per release and ~2.8 GiB for native checks.
  // Keep normal-sized targets and the bounded sccache available for rebuilds.
  const candidates = [
    [inactive, free < low ? 0 : 3],
    ["turbo", 0.25],
    [active, 3],
    ["target/debug", 5],
    // Only inspect large collections of small files as a last resort.
    ["cargo/registry", 1.5, low],
    ["pnpm", 2, low],
  ];
  for (const [relative, limit, threshold = reserve] of candidates) {
    if (free >= threshold) break;
    try {
      const path = cacheDirectory(workspace, relative);
      if (!path || (limit > 0 && !oversized(path, limit))) continue;
      rmSync(path, { recursive: true, maxRetries: 2 });
      log(`Removed ${relative}`);
    } catch (error) {
      log(`::warning::Cannot clean ${relative}: ${error.message}`);
    }
    free = freeGiB(workspace);
    log(`Windows cache volume: ${free.toFixed(2)} GiB free`);
  }
  if (free < minimum) {
    throw new Error(
      `Less than ${minimum} GiB free after cache maintenance. Free disk space before building.`,
    );
  }
  if (free < reserve) log("::warning::Windows cache volume has less than 12 GiB free.");
}

if (import.meta.main) {
  const { RUNNER_NAME, RUNNER_WORKSPACE, DESKTOP_ENV } = process.env;
  if (process.platform !== "win32" || RUNNER_NAME !== "win-ci-01" || !RUNNER_WORKSPACE) {
    throw new Error("Cache maintenance is only available on win-ci-01");
  }
  maintainWindowsCache({ workspace: RUNNER_WORKSPACE, environment: DESKTOP_ENV });
}
