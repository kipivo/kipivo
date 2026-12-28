import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parse as parseToml } from "smol-toml";
import { runCargo } from "./rust.js";

const root = resolve(import.meta.dirname, "../..");
const { workspace } = parseToml(readFileSync(join(root, "Cargo.toml"), "utf8"));
const pkg =
  workspace && typeof workspace === "object" && "package" in workspace
    ? workspace.package
    : undefined;
if (
  !pkg ||
  typeof pkg !== "object" ||
  !("version" in pkg) ||
  typeof pkg.version !== "string" ||
  !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(pkg.version)
) {
  throw new Error("Invalid Cargo workspace version");
}
export const rustVersion = pkg.version;

export async function sha256(file: string) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest("hex");
}

type RustProduct = "kipivo-core" | "kipivo-cli";
type Dependency = { pkg: string; dep_kinds: { kind: string | null }[] };
interface Metadata {
  packages: Crate[];
  resolve: { nodes: { id: string; deps: Dependency[] }[] };
}
interface Crate {
  id: string;
  name: string;
  version: string;
  source: string | null;
  manifest_path: string;
  license: string | null;
  authors: string[];
}

export async function notices(dir: string) {
  const files = (await readdir(dir, { withFileTypes: true }))
    .filter((f) => f.isFile() && /^(licen[cs]e|copying|notice)([.-]|$)/i.test(f.name))
    .map((f) => f.name)
    .sort();
  return (await Promise.all(files.map((f) => readFile(join(dir, f), "utf8")))).join("\n").trim();
}

export function runtimeCrates(meta: Metadata, product: RustProduct) {
  const entry = meta.packages.find((p) => !p.source && p.name === product);
  if (!entry) throw new Error("Missing Cargo metadata for " + product);
  const graph = new Map(meta.resolve.nodes.map((node) => [node.id, node.deps]));
  const reachable = new Set([entry.id]);
  for (const id of reachable) {
    for (const dep of graph.get(id) ?? []) {
      if (dep.dep_kinds.some(({ kind }) => kind === null)) reachable.add(dep.pkg);
    }
  }
  return meta.packages.filter((p) => p.source && reachable.has(p.id));
}

export async function rustNotices(product: RustProduct, triple: string) {
  const meta: Metadata = JSON.parse(
    runCargo(
      [
        "metadata",
        "--manifest-path",
        join(root, "Cargo.toml"),
        "--locked",
        "--filter-platform",
        triple,
        "--format-version",
        "1",
      ],
      { capture: true },
    ),
  );
  const mitTerms = (await notices(join(root, "packages/ui/node_modules/react"))).split(
    "Permission is hereby granted",
  )[1];
  const sections = [];
  for (const pkg of runtimeCrates(meta, product)) {
    const dir = dirname(pkg.manifest_path);
    let body = await notices(dir);
    if (!body && mitTerms && pkg.license?.includes("MIT")) {
      const owner = pkg.authors?.length ? pkg.authors.join(", ") : pkg.name;
      body = "Copyright (c) " + owner + "\n\nPermission is hereby granted" + mitTerms;
    }
    if (!body) throw new Error("License text missing for Rust crate " + pkg.name);
    // The bindings' licenses do not cover their bundled native sources.
    if (pkg.name === "libgit2-sys") {
      sections.push("libgit2\n\n" + (await readFile(join(dir, "libgit2/COPYING"), "utf8")));
      sections.push(
        "reftable\n\n" + (await readFile(join(dir, "libgit2/deps/reftable/LICENSE"), "utf8")),
      );
    }
    if (pkg.name === "libz-sys") {
      sections.push("zlib\n\n" + (await readFile(join(dir, "src/zlib/LICENSE"), "utf8")));
    }
    sections.push(
      [pkg.name + " " + pkg.version + " (" + (pkg.license ?? "unknown") + ")", body].join("\n\n"),
    );
  }
  return sections.sort();
}
