import { existsSync, globSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import GithubSlugger from "github-slugger";

const rootDocuments = [
  "AGENTS.md",
  "ARCHITECTURE.md",
  "README.md",
  "README.zh-CN.md",
  "CONTRIBUTING.md",
  "DESIGN.md",
  "PLAN.md",
  "SECURITY.md",
];

const generatedDirectories = new Set([
  ".git",
  ".output",
  ".source",
  ".turbo",
  "dist",
  "node_modules",
  "playwright-report",
  "target",
  "test-results",
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch (error) {
    if (asRecord(error)?.code === "ENOTDIR") return false;
    throw error;
  }
}

function* repositoryFiles(root: string, directory = ""): Generator<string> {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    if (generatedDirectories.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* repositoryFiles(root, path);
    else if (entry.isFile() || (entry.isSymbolicLink() && isFile(join(root, path)))) yield path;
  }
}

function readManifest(path: string, file: string, findings: string[]) {
  if (!isFile(path)) {
    findings.push(file + ": missing package.json");
    return;
  }
  try {
    const manifest = asRecord(JSON.parse(readFileSync(path, "utf8")));
    if (typeof manifest?.name === "string" && manifest.name.trim()) return manifest;
  } catch {
    // Report malformed JSON and invalid manifest shapes together.
  }
  findings.push(file + ": expected a valid package.json with a name");
}

function* exportTargets(value: unknown): Generator<string> {
  if (typeof value === "string") {
    if (value.startsWith("./")) yield value;
  } else if (value && typeof value === "object") {
    for (const entry of Object.values(value)) yield* exportTargets(entry);
  }
}

function exportExists(directory: string, target: string): boolean {
  if (!target.includes("*")) return isFile(join(directory, target));

  // An export wildcard can include slashes and substitutes the same value at each '*'.
  const prefix = target.slice(0, target.indexOf("*"));
  const base = prefix.slice(0, prefix.lastIndexOf("/") + 1);
  const [start, ...parts] = target.slice(base.length).split("*").map(RegExp.escape);
  const pattern = new RegExp("^" + start + "(.*)" + parts.join("(?:\\1)") + "$");
  const cwd = join(directory, base);
  return globSync("**/*", { cwd, exclude: (path) => basename(path) === "node_modules" }).some(
    (file) => pattern.test(file.split(sep).join("/")) && isFile(join(cwd, file)),
  );
}

function checkWorkspaces(root: string, workspaces: unknown, findings: string[]) {
  const patterns = asRecord(workspaces)?.packages;
  if (!Array.isArray(patterns) || patterns.some((pattern) => typeof pattern !== "string")) {
    findings.push("package.json: workspaces.packages must be an array of workspace globs");
    return;
  }

  for (const entry of globSync(patterns, { cwd: root, withFileTypes: true })) {
    const directory = join(entry.parentPath, entry.name);
    if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) continue;
    const file = relative(root, join(directory, "package.json"));
    const manifest = readManifest(join(root, file), file, findings);
    for (const target of new Set(exportTargets(manifest?.exports))) {
      if (!exportExists(directory, target)) {
        findings.push(file + ": missing export target " + target);
      }
    }
  }
}

function readMarkdown(path: string) {
  const slugger = new GithubSlugger();
  const anchors = new Set<string>();
  const links = new Set<string>();
  Bun.markdown.render(readFileSync(path, "utf8"), {
    heading(text) {
      anchors.add(slugger.slug(text));
      return "";
    },
    html: () => "",
    link(text, { href }) {
      links.add(href);
      return text;
    },
    image(_text, { src }) {
      links.add(src);
      return "";
    },
  });
  return { anchors, links };
}

function checkMarkdown(root: string, files: string[], findings: string[]) {
  const documents = new Map<string, ReturnType<typeof readMarkdown>>();
  function document(path: string) {
    const cached = documents.get(path);
    if (cached) return cached;
    const parsed = readMarkdown(path);
    documents.set(path, parsed);
    return parsed;
  }

  for (const file of files) {
    if (
      !rootDocuments.includes(file) &&
      !(dirname(file) === "architecture" && file.endsWith(".md"))
    ) {
      continue;
    }
    const source = join(root, file);
    for (const link of document(source).links) {
      if (/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(link)) continue;
      try {
        const hash = link.indexOf("#");
        const path = (hash === -1 ? link : link.slice(0, hash)).split("?")[0] ?? "";
        const fragment = hash === -1 ? "" : decodeURIComponent(link.slice(hash + 1));
        const target = path ? resolve(dirname(source), decodeURIComponent(path)) : source;
        if (!existsSync(target)) {
          findings.push(file + ": broken relative link " + link);
        } else if (
          fragment &&
          /\.md$/i.test(target) &&
          isFile(target) &&
          !document(target).anchors.has(fragment)
        ) {
          findings.push(file + ": missing Markdown heading for " + link);
        }
      } catch (error) {
        if (!(error instanceof URIError)) throw error;
        findings.push(file + ": malformed URL encoding in " + link);
      }
    }
  }
}

type Tool = "Bun" | "Rust";
type CheckPin = (tool: Tool, value: unknown, label: string) => void;

function checkImage(image: unknown, checkPin: CheckPin) {
  if (typeof image !== "string") return;
  const match =
    /^(?:(?:docker\.io|index\.docker\.io)\/)?(oven\/bun|(?:library\/)?rust):([^@\s]+)/.exec(image);
  if (match) checkPin(match[1] === "oven/bun" ? "Bun" : "Rust", match[2], image);
}

function checkShell(source: string, checkPin: CheckPin) {
  for (const rawLine of source.replace(/\\\r?\n/g, " ").split(/\r?\n/)) {
    const line = rawLine.replace(/(^|\s)#.*$/, "");
    const from = /^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)/i.exec(line);
    if (from) checkImage(from[1], checkPin);
    for (const [, key, version] of line.matchAll(
      /\b(BUN_VERSION|RUST_VERSION|RUST_TOOLCHAIN)\s*(?:=\s*|\s+)["']?([^\s"'#;]+)/g,
    )) {
      checkPin(key === "BUN_VERSION" ? "Bun" : "Rust", version, key ?? "");
    }
    for (const [, version] of line.matchAll(/(?:\bbun@|\bbun-v)(v?\d[\w.-]*)/g)) {
      checkPin("Bun", version, "Bun install");
    }
    for (const [, version] of line.matchAll(
      /\b(?:rustup\s+(?:toolchain\s+install|install|default|override\s+set)\s+|(?:cargo|rustc)\s+\+)["']?([\w.-]+)/g,
    )) {
      checkPin("Rust", version, "Rust toolchain");
    }
  }
}

function checkYaml(value: unknown, checkPin: CheckPin) {
  if (Array.isArray(value)) {
    for (const item of value) checkYaml(item, checkPin);
    return;
  }
  const record = asRecord(value);
  if (!record) return;

  if (typeof record.uses === "string") {
    const action =
      /^(dtolnay\/rust-toolchain|actions-rust-lang\/setup-rust-toolchain|actions-rs\/toolchain)@(.+)$/i.exec(
        record.uses,
      );
    if (action) {
      const toolchain = asRecord(record.with)?.toolchain;
      if (toolchain !== undefined) checkPin("Rust", toolchain, "toolchain");
      else if (action[1]?.toLowerCase() === "dtolnay/rust-toolchain") {
        checkPin("Rust", action[2], "Rust action toolchain");
      }
    }
  }
  for (const [key, entry] of Object.entries(record)) {
    if (key === "bun-version" || key === "BUN_VERSION") checkPin("Bun", entry, key);
    if (key === "rust-version" || key === "RUST_VERSION" || key === "RUST_TOOLCHAIN") {
      checkPin("Rust", entry, key);
    }
    if (key === "image" || key === "container") checkImage(entry, checkPin);
    if ((key === "run" || key === "build-args") && typeof entry === "string") {
      checkShell(entry, checkPin);
    }
    checkYaml(entry, checkPin);
  }
}

function checkToolchains(
  root: string,
  files: string[],
  packageManager: unknown,
  findings: string[],
) {
  const bun =
    typeof packageManager === "string" ? /^bun@(\d+\.\d+\.\d+)$/.exec(packageManager)?.[1] : "";
  if (!bun) findings.push("package.json: packageManager must pin an exact Bun version");
  let rust: string | undefined;
  try {
    const config = asRecord(
      Bun.TOML.parse(readFileSync(join(root, "rust-toolchain.toml"), "utf8")),
    );
    const channel = asRecord(config?.toolchain)?.channel;
    if (typeof channel === "string" && channel.trim()) rust = channel;
  } catch {
    // Report missing or malformed toolchain configuration below.
  }
  if (!rust) findings.push("rust-toolchain.toml: expected a [toolchain] channel");

  const workflows = join(".github", "workflows") + sep;
  for (const file of files) {
    if (
      !file.startsWith(workflows) &&
      !file.startsWith("infra" + sep) &&
      !basename(file).startsWith("Dockerfile")
    ) {
      continue;
    }
    if (/\.(?:md|dockerignore)$/i.test(file)) continue;
    const source = readFileSync(join(root, file), "utf8");
    const checkPin: CheckPin = (tool, value, label) => {
      if (typeof value !== "string" && typeof value !== "number") return;
      const expected = tool === "Bun" ? bun : rust;
      const version = String(value).match(
        /^(?:(?:nightly|beta|stable)-\d{4}-\d{2}-\d{2}|v?(\d+(?:\.\d+){0,2}(?:-(?:rc|canary)(?:\.\d+)?)?))(?=$|-)/,
      );
      // Release tags can carry an image variant or a Rust host suffix.
      const actual = version?.[1] ?? version?.[0];
      if (actual && expected && actual !== expected) {
        findings.push(
          file + ": " + label + " pins " + tool + " " + actual + ", expected " + expected,
        );
      }
    };
    if (/\.ya?ml$/i.test(file)) {
      try {
        checkYaml(Bun.YAML.parse(source), checkPin);
      } catch {
        findings.push(file + ": could not read YAML toolchain pins");
      }
    } else {
      checkShell(source, checkPin);
    }
  }
}

export function checkPolicy(root: string): string[] {
  root = resolve(root);
  const findings: string[] = [];
  const files = [...repositoryFiles(root)];
  const manifest = readManifest(join(root, "package.json"), "package.json", findings);
  if (manifest) {
    checkWorkspaces(root, manifest.workspaces, findings);
    checkToolchains(root, files, manifest.packageManager, findings);
  }
  checkMarkdown(root, files, findings);

  const e2e = join("tests", "e2e") + sep;
  for (const file of files) {
    if (/\.spec\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(file) && !file.startsWith(e2e)) {
      findings.push(file + ": *.spec.* belongs under tests/e2e/; use *.test.* here");
    }
  }
  return [...new Set(findings)].sort();
}

if (import.meta.main) {
  const findings = checkPolicy(resolve(import.meta.dir, ".."));
  for (const finding of findings) console.error(finding);
  if (findings.length > 0) process.exitCode = 1;
  else console.log("Repository policy checks passed.");
}
