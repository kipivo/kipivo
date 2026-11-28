import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fixture = await mkdtemp(join(tmpdir(), "kipivo-e2e-"));
const child = Bun.spawn(
  [
    "node",
    "node_modules/@playwright/test/cli.js",
    "test",
    "-c",
    "tests/e2e/playwright.config.mts",
    ...process.argv.slice(2),
  ],
  {
    env: { ...process.env, KIPIVO_E2E_DIRECTORY: fixture },
    stdio: ["inherit", "inherit", "inherit"],
  },
);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
try {
  process.exitCode = await child.exited;
} finally {
  await rm(fixture, { recursive: true, force: true });
}
