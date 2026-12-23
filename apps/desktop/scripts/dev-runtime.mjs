import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { chmod, mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { runtimeEntries } from "./environment.mjs";

const output = fileURLToPath(new URL("../../../.cache/desktop-runtime", import.meta.url));

// Publish only complete, changed modules. A failed rebuild leaves the last worker usable.
async function publish(path, target) {
  await chmod(path, 0o600);
  const current = lstatSync(target, { throwIfNoEntry: false });
  if (
    current?.isFile() &&
    current.nlink === 1 &&
    (process.platform === "win32" || (current.mode & 0o077) === 0) &&
    (await readFile(path)).equals(await readFile(target))
  ) {
    await rm(path);
    return;
  }
  await rename(path, target);
}

export async function withDevRuntime({ watch, directory = output, entries = runtimeEntries }, run) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = lstatSync(directory);
  if (!info.isDirectory() || (process.platform !== "win32" && (info.mode & 0o077) !== 0))
    throw new Error("Expected a private directory for the desktop runtime: " + directory);

  const watchers = [];
  async function start({ root, name }) {
    const file = name + ".mjs";
    const stage = "." + randomUUID() + "-" + file;
    const result = await build({
      root,
      build: {
        outDir: directory,
        emptyOutDir: false,
        rolldownOptions: { output: { entryFileNames: stage } },
        watch: watch ? {} : null,
        minify: false,
        reportCompressedSize: false,
      },
      plugins: [
        {
          name: "kipivo:publish-runtime",
          writeBundle: () => publish(join(directory, stage), join(directory, file)),
        },
      ],
    });
    if (!watch) return;
    watchers.push(result);
    await new Promise((resolve, reject) => {
      result.on("event", (event) => {
        if (event.code === "ERROR") reject(event.error);
        if (event.code === "BUNDLE_END") resolve();
      });
    });
  }

  try {
    // Vite sets NODE_ENV during build. Restore it before starting the UI dev server.
    const previous = process.env.NODE_ENV;
    const builds = await Promise.allSettled(entries.map(start));
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
    for (const result of builds) if (result.status === "rejected") throw result.reason;
    return await run(directory);
  } finally {
    await Promise.all(watchers.map((watcher) => watcher.close()));
  }
}
