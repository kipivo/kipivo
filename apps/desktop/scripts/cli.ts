import { appendFile } from "node:fs/promises";
import { resolve } from "node:path";
import { type CommandDef, type CommandContext, type CommandMeta, runMain } from "citty";

export const desktopRoot = resolve(import.meta.dirname, "..");

export async function withDesktopCwd<T>(fn: () => T) {
  const previous = process.cwd();
  if (resolve(previous) !== desktopRoot) process.chdir(desktopRoot);
  try {
    return await fn();
  } finally {
    if (resolve(process.cwd()) !== resolve(previous)) process.chdir(previous);
  }
}

type DesktopTask = {
  meta: CommandMeta & { name: string };
  args?: CommandDef["args"];
  run(context: CommandContext): void | Promise<void>;
};

export function defineDesktopCommand({ run, ...config }: DesktopTask) {
  return {
    ...config,
    run: (ctx: CommandContext) => withDesktopCwd(() => run(ctx)),
  } satisfies CommandDef;
}

const tasks: DesktopTask[] = [
  {
    meta: {
      name: "dev",
      description: "Prepare helpers and launch the desktop app with Vite Fast Refresh",
    },
    args: {
      test: {
        type: "boolean",
        description: "Run the automated HMR regression test instead of interactive dev mode",
        default: false,
      },
      "skip-runtime": {
        type: "boolean",
        description: "Skip preparing local helpers before starting dev mode",
        default: false,
      },
    },
    async run({ args }) {
      if (!args.test && !args["skip-runtime"]) {
        const { runPrepareRuntime } = await import("./runtime.js");
        await runPrepareRuntime();
      }
      const { runDesktopDev } = await import("./dev.js");
      await runDesktopDev({ testing: Boolean(args.test) });
    },
  },

  {
    meta: {
      name: "dev-host",
      description: "Run the Go desktop host directly against prebuilt UI and worker artifacts",
    },
    async run() {
      const { runDevHost } = await import("./lib/host-tasks.js");
      await runDevHost();
    },
  },

  {
    meta: {
      name: "runtime",
      description: "Stage verified kipivo-core helper into .cache/runtime",
    },
    async run() {
      const { runPrepareRuntime } = await import("./runtime.js");
      await runPrepareRuntime();
    },
  },

  {
    meta: {
      name: "generate",
      description: "Regenerate typed WebView IPC bindings (src/bindings.gen.ts)",
    },
    async run() {
      const { runGenerateBindings } = await import("./lib/host-tasks.js");
      runGenerateBindings();
    },
  },

  {
    meta: {
      name: "check-host",
      description: "Run gofmt, bindings drift check, go vet -tags=e2e, and go test -race",
    },
    async run({ rawArgs }) {
      const { runCheckHost } = await import("./check-host.js");
      const files = rawArgs.filter((arg) => !arg.startsWith("-"));
      await runCheckHost(files);
    },
  },

  {
    meta: {
      name: "bench-host",
      description: "Measure median warm Go host recompile-and-link latency",
    },
    async run() {
      const { runBenchHost } = await import("./bench-host.js");
      await runBenchHost();
    },
  },

  {
    meta: {
      name: "bundle",
      description: "Build and verify the signed macOS or portable Windows ZIP and manifest",
    },
    async run() {
      const { runDesktopBundle } = await import("./bundle.js");
      await runDesktopBundle();
    },
  },

  {
    meta: {
      name: "verify-bundle",
      description: "Extract and verify the packaged desktop archive and release manifest",
    },
    async run() {
      const { extractAndVerifyBundle } = await import("./lib/bundle-verify.js");
      const files = await extractAndVerifyBundle({});
      if (process.env.GITHUB_OUTPUT) {
        await appendFile(
          process.env.GITHUB_OUTPUT,
          `zip=${resolve(files.zipPath)}\nmanifest=${resolve(files.manifestPath)}\n`,
        );
      }
    },
  },

  {
    meta: {
      name: "e2e",
      description: "Run desktop WebView E2E tests against prebuilt host artifacts",
    },
    async run() {
      const { testDesktop } = await import("./lib/desktop-tests.js");
      testDesktop();
    },
  },

  {
    meta: {
      name: "smoke",
      description: "Run packaged macOS app startup and bundle smoke verification",
    },
    async run() {
      const { runDesktopSmoke } = await import("./smoke.js");
      await runDesktopSmoke();
    },
  },

  {
    meta: {
      name: "integrations",
      description: "Test API device login and optional installed CLIs",
    },
    async run() {
      const { runDesktopIntegrations } = await import("./lib/host-tasks.js");
      runDesktopIntegrations();
    },
  },
];

export const desktopCommand = {
  meta: {
    name: "desktop",
    description: "Kipivo desktop build, host checks, packaging, and test tasks",
  },
  subCommands: Object.fromEntries(
    tasks.map((task) => [task.meta.name, () => defineDesktopCommand(task)]),
  ),
} satisfies CommandDef;

if (import.meta.main) {
  await runMain(desktopCommand);
}
