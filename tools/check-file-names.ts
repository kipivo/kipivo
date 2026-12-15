import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

const kebab = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const pascal = /^[A-Z][A-Za-z0-9]*$/;
const hook = /^use[A-Z][A-Za-z0-9]*$/;
const snake = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;

export function namingIssue(path: string): string | undefined {
  if (path.includes("/") && !/^(apps|packages|tools|e2e)\//.test(path)) return;
  if (
    path === "apps/desktop/src/router.tsx" ||
    path.startsWith("apps/desktop/src/routes/") ||
    path.startsWith("packages/db/drizzle/") ||
    path.endsWith(".gen.ts")
  )
    return;

  const parts = path.split("/");
  const file = parts.pop()!;
  const source = /^(.+)\.(go|css|[cm]?[jt]s|[jt]sx|swift)$/.exec(file);
  if (!source) return;
  const invalidDir = parts.find((part) => part !== "__tests__" && !kebab.test(part));
  if (invalidDir) return `directory "${invalidDir}" must use kebab-case`;

  const base = source[1]!;
  const extension = source[2]!;
  if (extension === "go") return snake.test(base) ? undefined : "use snake_case for Go files";
  if (extension === "css")
    return kebab.test(base.replace(/\.module$/, "")) ? undefined : "use kebab-case for stylesheets";
  if (extension === "swift") return kebab.test(base) ? undefined : "use kebab-case for scripts";

  const name = base.replace(/\.(test|spec|config|d)$/, "");
  if (hook.test(name)) return;
  if (extension === "tsx" || extension === "jsx") {
    return name === "index" || pascal.test(name)
      ? undefined
      : "use PascalCase for React components";
  }
  if (/\.(test|spec)$/.test(base) && pascal.test(name)) return;
  if (!kebab.test(name)) return "use kebab-case for modules or useCamelCase for hooks";
}

if (import.meta.main) {
  // Include new files, skip ignored output and omit paths deleted only in the working tree.
  const paths = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      encoding: "utf8",
    },
  );
  for (const path of paths.split("\0")) {
    const issue = namingIssue(path);
    if (issue && existsSync(path)) {
      console.error(`${path} — ${issue}`);
      process.exitCode = 1;
    }
  }
}
