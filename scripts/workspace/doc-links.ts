import { existsSync, globSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const defaultRoot = path.resolve(import.meta.dirname, "../..");
const site = "apps/docs/content/docs";
const adrIndex = "docs/adr/README.md";

export function slugifyHeading(heading: string) {
  return heading
    .toLowerCase()
    .replace(/[`*_~]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");
}

function collectHeadingSlugs(filePath: string) {
  const slugs = new Set<string>();
  const counts = new Map<string, number>();
  let inFence = false;
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    if (/^(`{3,}|~{3,})/.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = line.match(/^#{1,6}\s+(.+?)\s*#*$/);
    if (!match?.[1]) continue;
    const base = slugifyHeading(match[1]);
    if (!base) continue;
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    slugs.add(seen === 0 ? base : `${base}-${seen}`);
  }
  return slugs;
}

function stripFencedCodeBlocks(markdown: string) {
  const lines = [];
  let inFence = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^(`{3,}|~{3,})/.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) lines.push(line);
  }
  return lines.join("\n");
}

export function collectMarkdownFiles(root = defaultRoot) {
  const candidates = [
    "README.md",
    "ARCHITECTURE.md",
    "AGENTS.md",
    "apps/docs/README.md",
    "apps/web/DESIGN.md",
    "apps/web/PRODUCT.md",
    ...globSync(site + "/**/*.mdx", { cwd: root }),
    ...globSync("docs/**/*.md", { cwd: root }),
    ...globSync("skills/**/*.md", { cwd: root }),
  ];
  return [...new Set(candidates.map((file) => file.replaceAll("\\", "/")))].filter((file) =>
    existsSync(path.join(root, file)),
  );
}

export function checkDocLinks(root = defaultRoot) {
  const files = collectMarkdownFiles(root);
  const headingCache = new Map<string, Set<string>>();
  const errors: string[] = [];
  const unlisted = new Set(
    files
      .filter((file) => /^docs\/adr\/\d{4}-[^/]+\.md$/.test(file))
      .map((file) => path.resolve(root, file)),
  );
  const routes = new Map<string, string>();
  for (const file of files) {
    if (!file.startsWith(site + "/")) continue;
    const slug = file.slice(site.length, -".mdx".length).replace(/\/index$/, "");
    routes.set("/docs" + slug, path.join(root, file));
  }
  const meta = site + "/meta.json";
  if (existsSync(path.join(root, meta))) {
    const { pages }: { pages?: unknown[] } = JSON.parse(
      readFileSync(path.join(root, meta), "utf8"),
    );
    for (const entry of pages ?? []) {
      // Only plain page IDs refer to local articles. Fumadocs also allows separators and links.
      if (
        typeof entry === "string" &&
        /^[\w][\w/-]*$/.test(entry) &&
        !routes.has(entry === "index" ? "/docs" : "/docs/" + entry)
      ) {
        errors.push(`${meta}: missing sidebar page "${entry}"`);
      }
    }
  }

  function headingsFor(absPath: string) {
    let cached = headingCache.get(absPath);
    if (!cached) {
      cached = collectHeadingSlugs(absPath);
      headingCache.set(absPath, cached);
    }
    return cached;
  }

  for (const relative of files) {
    const absFile = path.join(root, relative);
    const body = stripFencedCodeBlocks(readFileSync(absFile, "utf8"));
    for (const match of body.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const raw = match[1];
      if (!raw || /^(?:https?:|mailto:|tel:|data:)/i.test(raw)) continue;
      const [href, anchor] = raw.split("#", 2);
      const rawPath = href?.split("?", 1)[0] ?? "";
      const isRoute = relative.endsWith(".mdx") && /^\/docs(?:\/|$)/.test(rawPath);
      const targetPath = isRoute
        ? routes.get(rawPath.replace(/\/$/, ""))
        : rawPath
          ? path.resolve(path.dirname(absFile), rawPath)
          : absFile;
      if (!targetPath) {
        errors.push(`${relative}: missing documentation page "${raw}"`);
        continue;
      }
      if (!existsSync(targetPath)) {
        errors.push(`${relative}: broken relative link "${raw}"`);
        continue;
      }
      if (relative === adrIndex) unlisted.delete(targetPath);
      if (anchor && statSync(targetPath).isFile() && /\.mdx?$/.test(targetPath)) {
        const slugs = headingsFor(targetPath);
        let decoded;
        try {
          decoded = decodeURIComponent(anchor).toLowerCase();
        } catch {
          errors.push(`${relative}: invalid heading encoding in "${raw}"`);
          continue;
        }
        if (!slugs.has(decoded)) {
          errors.push(`${relative}: missing heading anchor "#${anchor}" in "${raw}"`);
        }
      }
    }
  }
  for (const file of unlisted) {
    errors.push(`${adrIndex}: missing decision "${path.basename(file)}"`);
  }
  return errors;
}

// Check literal examples without executing any command copied from a guide.
export function checkDocCommands(root = defaultRoot) {
  const manifest = (file: string) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
  const workspace: { scripts: Record<string, string>; workspaces: { packages: string[] } } =
    manifest("package.json");
  const scripts = new Map<string, Set<string>>();
  scripts.set("", new Set(Object.keys(workspace.scripts ?? {})));
  for (const pattern of workspace.workspaces.packages) {
    for (const file of globSync(pattern + "/package.json", { cwd: root })) {
      const pkg: { name: string; scripts?: Record<string, string> } = manifest(file);
      scripts.set(pkg.name, new Set(Object.keys(pkg.scripts ?? {})));
    }
  }
  const errors = [];
  for (const file of collectMarkdownFiles(root)) {
    // ADRs preserve the tools in use at the time of a decision.
    if (file.startsWith("docs/adr/")) continue;
    const source = readFileSync(path.join(root, file), "utf8");
    const examples = source.matchAll(/^```([^\n]*)\n([\s\S]*?)^```[ \t]*\r?$|`([^`\n]+)`/gm);
    for (const [, language, block, inline] of examples) {
      if (block && !/^(sh|bash|zsh|shell|powershell|pwsh)$/.test(language?.trim() ?? "")) continue;
      const example = inline ?? block ?? "";
      for (const [command, filter, task] of example.matchAll(
        /\bbun run (?:--filter ([\w@/.-]+) )?([\w][\w:.-]*)/g,
      )) {
        if (task && !scripts.get(filter ?? "")?.has(task)) {
          errors.push(`${file}: unknown workspace command "${command}"`);
        }
      }
    }
  }
  return errors;
}

export function runDocLinkChecks(root = defaultRoot) {
  const errors = [...checkDocLinks(root), ...checkDocCommands(root)];
  if (errors.length > 0) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
    return false;
  }
  console.log("Documentation links, ADR index and Bun script checks passed.");
  return true;
}
