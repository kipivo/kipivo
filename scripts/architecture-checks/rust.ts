import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "smol-toml";

// The Node-only architecture job runs without a Rust toolchain. Check the
// declared graph here. Cargo also compiles the read libraries without core.
// Each key is a required crate. Only core composes the execution libraries.
const dependencies: Record<string, string[]> = {
  cli: ["kipivo-core"],
  core: ["kipivo-analysis", "kipivo-git", "kipivo-security", "kipivo-agent"],
  agent: [],
  git: ["kipivo-security"],
  analysis: ["kipivo-security"],
  security: [],
};

const binaryCrates = new Set(["core", "cli"]);

function table(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function* declarations(manifest: Record<string, unknown>) {
  for (const scope of [manifest, ...Object.values(table(manifest.target)).map(table)]) {
    for (const kind of ["dependencies", "dev-dependencies", "build-dependencies"]) {
      for (const [dep, value] of Object.entries(table(scope[kind]))) {
        yield { dep, spec: table(value), dev: kind === "dev-dependencies" };
      }
    }
  }
}

function permitted(name: string, dep: string, dev: boolean) {
  if (dep.startsWith("kipivo-")) return dependencies[name]?.includes(dep);
  if (name === "core") return dev ? ["git2", "serde_json"].includes(dep) : dep !== "git2";
  if (name === "cli") return dep !== "git2";
  if (name === "agent") return dep !== "git2";
  if (name === "git") return dep === "git2";
  return name === "analysis" && dep !== "git2";
}

export function checkRustWorkspace(root: string) {
  const errors: string[] = [];
  const read = (file: string) => parse(readFileSync(path.join(root, file), "utf8"));
  if (!existsSync(path.join(root, "Cargo.toml"))) {
    if (existsSync(path.join(root, "crates")))
      errors.push("Cargo.toml: missing Cargo workspace manifest");
    return errors;
  }
  const manifest = read("Cargo.toml");
  if (manifest.package) errors.push("Cargo.toml: keep the workspace root virtual");
  const workspace = table(manifest.workspace);
  const shared = table(workspace.dependencies);
  const members = Array.isArray(workspace.members) ? workspace.members : [];
  const manifests = globSync("crates/*/Cargo.toml", { cwd: root });
  const names = manifests.map((file) => path.basename(path.dirname(file)));
  const allowed = Object.keys(dependencies);
  const memberNames = members
    .filter((entry): entry is string => typeof entry === "string" && entry.startsWith("crates/"))
    .map((entry) => entry.slice("crates/".length));
  const unknownMember =
    members.length !== memberNames.length ||
    memberNames.some((name) => !allowed.includes(name)) ||
    names.some((name) => !allowed.includes(name));
  const missingRequired = allowed.some(
    (name) => !memberNames.includes(name) || !names.includes(name),
  );
  const mismatched =
    memberNames.length !== names.length || names.some((name) => !memberNames.includes(name));
  if (unknownMember || missingRequired || mismatched) {
    errors.push("Cargo.toml: register the Rust workspace members in architecture-checks/rust.ts");
  }

  for (const name of names) {
    const dir = "crates/" + name;
    const file = dir + "/Cargo.toml";
    const manifest = read(file);
    const pkg = table(manifest.package);
    if (pkg.name !== "kipivo-" + name) errors.push(file + ": invalid crate name");
    for (const field of ["version", "edition", "rust-version", "publish"]) {
      if (table(pkg[field]).workspace !== true)
        errors.push(file + ": inherit " + field + " from the workspace");
    }
    if (
      manifest.bin ||
      existsSync(path.join(root, dir, "src/bin")) ||
      (!binaryCrates.has(name) && existsSync(path.join(root, dir, "src/main.rs")))
    ) {
      errors.push(
        file + ": only crates/core/src/main.rs or crates/cli/src/main.rs may ship a binary",
      );
    }

    for (const { dep, spec, dev } of declarations(manifest)) {
      const source = table(shared[dep]);
      const expectedPath = dep.startsWith("kipivo-")
        ? "crates/" + dep.slice("kipivo-".length)
        : undefined;
      if (
        spec.workspace !== true ||
        !Object.hasOwn(shared, dep) ||
        spec.package ||
        spec.path ||
        source.package ||
        source.path !== expectedPath
      ) {
        errors.push(file + ": inherit dependency " + dep + " by name from the workspace");
      }
      if (!permitted(name, dep, dev)) errors.push(file + ": forbidden Rust dependency " + dep);
      if (dep === "kipivo-security" && (source.features || (name !== "core" && spec.features))) {
        errors.push(file + ": only kipivo-core may enable the sandbox");
      }
    }

    const features = table(manifest.features);
    if (
      name !== "core" &&
      Object.values(features).some(
        (flags) =>
          Array.isArray(flags) &&
          flags.some((flag) => flag === "sandbox" || flag === "kipivo-security/sandbox"),
      )
    ) {
      errors.push(file + ": sandbox execution must remain opt-in for kipivo-core");
    }
  }
  return errors;
}
