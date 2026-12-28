import { appendFile } from "node:fs/promises";
import path from "node:path";
import { type CommandDef, defineCommand, runMain } from "citty";
import pc from "picocolors";

const root = path.resolve(import.meta.dirname, "..");

function makeDbSubcommand(task: "up" | "down" | "setup" | "migrate", description: string) {
  return defineCommand({
    meta: { name: task, description },
    async run({ rawArgs }) {
      if (rawArgs.length) throw new Error(`db ${task} takes no arguments.`);
      if (task === "migrate") {
        const { runMigrations } = await import("./database/migrate.js");
        return runMigrations();
      }
      const { runCompose } = await import("./database/compose.js");
      await runCompose(task);
    },
  });
}

const checkCommand = defineCommand({
  meta: {
    name: "check",
    description: "Run lint, architecture, skills, Rust, desktop, or full workspace checks",
  },
  subCommands: {
    js: defineCommand({
      meta: { name: "js", description: "Run JS/TS workspace checks (bun run check)" },
      async run() {
        const { runWorkspaceChecks } = await import("./workspace/check.js");
        process.exitCode = await runWorkspaceChecks();
      },
    }),
    all: defineCommand({
      meta: {
        name: "all",
        description: "Run both JS/TS and desktop native checks (bun run check:all)",
      },
      async run() {
        const { runWorkspaceChecks } = await import("./workspace/check.js");
        process.exitCode = await runWorkspaceChecks({ all: true });
      },
    }),
    arch: defineCommand({
      meta: {
        name: "arch",
        description: "Verify package dependency and browser/server boundaries",
      },
      async run() {
        const { runArchitectureChecks } = await import("./architecture-checks/run.js");
        runArchitectureChecks(root);
      },
    }),
    skills: defineCommand({
      meta: {
        name: "skills",
        description: "Verify project skills, symlinks, and third-party pins",
      },
      async run() {
        const { runSkillChecks } = await import("./workspace/skills.js");
        runSkillChecks(root);
      },
    }),
    docs: defineCommand({
      meta: {
        name: "docs",
        description: "Check Markdown and MDX links, public navigation and documented Bun scripts",
      },
      async run() {
        const { runDocLinkChecks } = await import("./workspace/doc-links.js");
        runDocLinkChecks(root);
      },
    }),
    rust: defineCommand({
      meta: { name: "rust", description: "Run Cargo fmt, clippy, and workspace tests" },
      args: {
        task: {
          type: "positional",
          description: "Rust check mode: all, fmt, or test",
          default: "all",
        },
      },
      async run({ args, rawArgs }) {
        const { parseRustCheckArgs, runRustCheck } = await import("./workspace/rust.js");
        const { task, extra } = parseRustCheckArgs(args, rawArgs);
        runRustCheck(task, extra);
      },
    }),
    desktop: defineCommand({
      meta: { name: "desktop", description: "Run desktop host, bindings, and Rust checks" },
      async run() {
        const { runDesktopChecks } = await import("./workspace/check.js");
        process.exitCode = await runDesktopChecks();
      },
    }),
  },
});

const dbCommand = defineCommand({
  meta: { name: "db", description: "Manage local PostgreSQL or migrate a selected database" },
  subCommands: {
    migrate: makeDbSubcommand(
      "migrate",
      "Apply Drizzle migrations to the selected PostgreSQL database",
    ),
    setup: makeDbSubcommand("setup", "Initialize .env, start Postgres, and run Drizzle migrations"),
    up: makeDbSubcommand("up", "Start the local Postgres container and wait until healthy"),
    down: makeDbSubcommand("down", "Stop the local Postgres container"),
  },
});

const browserCommand = defineCommand({
  meta: {
    name: "browser",
    description: "Install Playwright Chromium or run production browser E2E tests",
  },
  subCommands: {
    install: defineCommand({
      meta: { name: "install", description: "Install Playwright Chromium into .cache/playwright" },
      async run({ rawArgs }) {
        const { runBrowser } = await import("./workspace/browser.js");
        runBrowser("install", rawArgs);
      },
    }),
    test: defineCommand({
      meta: { name: "test", description: "Run Playwright browser E2E tests" },
      async run({ rawArgs }) {
        const { runBrowser } = await import("./workspace/browser.js");
        runBrowser("test", rawArgs);
      },
    }),
  },
});

const startCommand = defineCommand({
  meta: { name: "start", description: "Start a built workspace service" },
  args: {
    service: {
      type: "positional",
      description: "Service to start (web, api, relay or docs)",
      required: true,
    },
  },
  async run({ args }) {
    const { runCheck } = await import("./workspace/check.js");
    process.exitCode = await runCheck([
      "bun",
      "--no-env-file",
      path.join(root, "scripts/workspace/start.ts"),
      String(args.service),
    ]);
  },
});

const turboCommand = defineCommand({
  meta: {
    name: "turbo",
    description: "Run Turborepo tasks with isolated cache dir and platform build key",
  },
  async run({ rawArgs }) {
    const { runTurbo } = await import("./workspace/turbo.js");
    runTurbo(rawArgs);
  },
});

const doctorCommand = defineCommand({
  meta: {
    name: "doctor",
    description:
      "Check local Node, Bun, Go, Rust, Docker, Playwright, and desktop helper readiness",
  },
  args: {
    topic: {
      type: "positional",
      required: false,
      description: "Use env to check service settings without printing values",
    },
    service: { type: "string", description: "Limit env checks to api, web, relay or docs" },
    production: { type: "boolean", description: "Check only deployment environment variables" },
    json: {
      type: "boolean",
      description: "Print machine-readable JSON diagnostics",
      default: false,
    },
  },
  async run({ args }) {
    if (args.topic === "env") {
      if (args.service !== undefined && !["api", "web", "docs", "relay"].includes(args.service)) {
        throw new Error("Expected api, web, docs or relay");
      }
      const { runCheck } = await import("./workspace/check.js");
      process.exitCode = await runCheck([
        "bun",
        "--no-env-file",
        path.join(root, "scripts/workspace/doctor-env.ts"),
        ...(args.service !== undefined ? ["--service", args.service] : []),
        ...(args.production ? ["--production"] : []),
        ...(args.json ? ["--json"] : []),
      ]);
      return;
    }
    if (args.topic || args.production || args.service !== undefined) {
      throw new Error("Use doctor env [--service api|web|relay|docs] [--production] [--json]");
    }
    const { collectDiagnostics, formatDiagnostics } = await import("./workspace/doctor.js");
    const report = collectDiagnostics();
    console.log(args.json ? JSON.stringify(report, null, 2) : formatDiagnostics(report));
    if (!report.ok) process.exitCode = 1;
  },
});

const ciCommand = defineCommand({
  meta: {
    name: "ci",
    description: "CI helper subcommands (local change detection and output formatting)",
  },
  subCommands: {
    "railway-paths": defineCommand({
      meta: {
        name: "railway-paths",
        description: "Print the Railway watch paths for each service from its Dockerfile",
      },
      async run() {
        const { railwayWatchPaths } = await import("./workspace/ci-detect.js");
        console.log(JSON.stringify(railwayWatchPaths(), null, 2));
      },
    }),
    "detect-desktop": defineCommand({
      meta: {
        name: "detect-desktop",
        description: "Determine whether changes since a base commit require desktop native checks",
      },
      args: {
        base: {
          type: "string",
          description: "Base git commit SHA or ref (defaults to origin/canary)",
          default: "origin/canary",
        },
        head: { type: "string", description: "Head git ref", default: "HEAD" },
        "github-output": {
          type: "boolean",
          description: "Append desktop=true|false to GITHUB_OUTPUT when set",
          default: false,
        },
      },
      async run({ args }) {
        const { detectDesktopChanges } = await import("./workspace/ci-detect.js");
        const result = detectDesktopChanges({
          base: args.base ? String(args.base) : undefined,
          head: String(args.head || "HEAD"),
        });
        console.log(`desktop=${result.desktop} (${result.reason})`);
        if (args["github-output"] && process.env.GITHUB_OUTPUT) {
          await appendFile(process.env.GITHUB_OUTPUT, `desktop=${result.desktop}\n`);
        }
      },
    }),
  },
});

async function cleanCommand() {
  const { cleanFlags, parseCleanArgs, runClean } = await import("./workspace/clean.js");
  return defineCommand({
    meta: {
      name: "clean",
      description: "Remove local build outputs and caches while protecting .publishing backups",
    },
    args: cleanFlags,
    async run({ rawArgs }) {
      const options = parseCleanArgs(rawArgs);
      const plan = await runClean(options);
      const verb = options.dryRun ? pc.cyan("Would remove") : pc.green("Removed");
      for (const item of plan.remove) console.log(`${verb}: ${item.path}`);
      for (const item of plan.skipped) {
        console.warn(`${pc.yellow("Skipped")}: ${item.path} (${item.reason})`);
      }
      if (!plan.remove.length && !plan.skipped.length) console.log(pc.dim("Nothing to clean."));
    },
  });
}

const releaseCommand = defineCommand({
  meta: {
    name: "release",
    description: "Desktop release metadata",
  },
  subCommands: {
    "bump-build": defineCommand({
      meta: { name: "bump-build", description: "Increment the desktop build number" },
      args: {
        "dry-run": {
          type: "boolean",
          description: "Print the next build number without writing files",
          default: false,
        },
      },
      async run({ args }) {
        const { bumpBuild } = await import("../apps/desktop/scripts/lib/bump-build.js");
        const next = await bumpBuild(
          path.join(root, "apps/desktop/scripts/release.json"),
          Boolean(args["dry-run"]),
        );
        console.log(JSON.stringify(next, null, 2));
      },
    }),
  },
});

export const rootCommand = {
  meta: {
    name: "kipivo",
    description: "Kipivo workspace automation, diagnostics, and release CLI",
  },
  subCommands: {
    check: async () => checkCommand,
    db: async () => dbCommand,
    browser: async () => browserCommand,
    start: async () => startCommand,
    turbo: async () => turboCommand,
    desktop: () => import("../apps/desktop/scripts/cli.js").then((m) => m.desktopCommand),
    terminal: async () =>
      defineCommand({
        meta: {
          name: "terminal",
          description: "Test the Rust CLI and REPL against a loopback model",
        },
        args: {
          task: { type: "positional", required: true, description: "test" },
          turns: { type: "string", description: "Also exercise 40–10000 turns per REPL transport" },
        },
        async run({ args }) {
          if (args.task !== "test") throw new Error("Expected terminal test");
          const { runTerminal } = await import("./terminal/run.js");
          await runTerminal("test", [], args.turns);
        },
      }),
    doctor: async () => doctorCommand,
    ci: async () => ciCommand,
    clean: cleanCommand,
    release: async () => releaseCommand,
  },
} satisfies CommandDef;

if (import.meta.main) {
  await runMain(rootCommand);
}
