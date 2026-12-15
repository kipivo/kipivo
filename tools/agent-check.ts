type Scope = "desktop" | "api" | "docs" | "full";

export function detectScope(status: string): Scope {
  const scopes = new Set<Scope>();
  // git status -z --no-renames represents a move as deletion + addition.
  for (const entry of status.split("\0")) {
    if (!entry) continue;
    const file = entry.slice(3);
    if (file.startsWith("apps/desktop/") || file.startsWith("packages/ui/")) {
      scopes.add("desktop");
    } else if (/^(apps\/api|packages\/(db|auth|email))\//.test(file)) {
      scopes.add("api");
    } else if (!file.endsWith(".md") && !file.startsWith(".agents/skills/")) {
      return "full";
    }
  }
  if (scopes.size > 1 || !status) return "full";
  if (scopes.has("desktop")) return "desktop";
  if (scopes.has("api")) return "api";
  return "docs";
}

function pendingScope(): Scope {
  const git = Bun.spawnSync(
    ["git", "--no-optional-locks", "status", "--porcelain=v1", "-z", "--no-renames", "-uall"],
    { stderr: "inherit" },
  );
  if (!git.success) throw new Error("无法读取 Git 工作区，请检查仓库路径");
  return detectScope(git.stdout.toString());
}

export function commands(scope: Scope): string[][] {
  if (scope === "full") return [["check"]];
  const steps = [["lint"], ["format:check"]];
  switch (scope) {
    case "desktop":
      return [...steps, ["turbo", "run", "typecheck", "test", "build:web", "--filter=desktop..."]];
    case "api":
      return [...steps, ["db:check"], ["build:api"]];
    case "docs":
      return [...steps, ["check:agent"]];
  }
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const targets = args.filter((arg) => arg !== "--plan");
  const target = targets[0];
  if (targets.length > 1 || (target !== undefined && target !== "api" && target !== "desktop")) {
    console.error("用法  bun run agent:check [desktop|api] [--plan]");
    process.exit(2);
  }
  const scope = target ?? pendingScope();
  console.log(`检查范围  ${scope}（${target ? "手动指定" : "根据工作区自动选择"}）`);
  for (const step of commands(scope)) {
    console.log(`  bun run ${step.join(" ")}`);
    if (args.includes("--plan")) continue;
    const child = Bun.spawnSync([process.execPath, "run", ...step], {
      stdout: "inherit",
      stderr: "inherit",
    });
    if (!child.success) process.exit(child.exitCode || 1);
  }
}
