import path from "node:path";

const host = "apps/desktop/src-tauri";
const agent = "crates/agent";
const members = new Map([
  [host, "kipivo-desktop"],
  [agent, "kipivo-agent"],
]);
const agentDependencies = new Set(["serde", "tokio", "process-wrap", "portable-pty"]);

// Use Cargo's resolved package names, including aliases, build scripts and other targets.
export function checkNativeArchitecture(metadata) {
  const errors = [];
  const missing = new Set(members.keys());
  const relative = (dir) => path.relative(metadata.workspace_root, dir).split(path.sep).join("/");
  for (const pkg of metadata.packages) {
    if (!metadata.workspace_members.includes(pkg.id)) continue;
    const unit = relative(path.dirname(pkg.manifest_path));
    missing.delete(unit);
    const expected = members.get(unit);
    if (!expected) {
      errors.push(`${unit}: register this crate in scripts/architecture-checks/native.mjs`);
      continue;
    }
    if (pkg.name !== expected) errors.push(`${unit}: expected crate name "${expected}"`);
    for (const dep of pkg.dependencies) {
      if (dep.path || dep.name.startsWith("kipivo-")) {
        if (
          unit === host &&
          dep.name === members.get(agent) &&
          dep.path &&
          relative(dep.path) === agent
        ) {
          continue;
        }
        errors.push(`${unit}: forbidden native dependency "${dep.name}"`);
      } else if (unit === host && dep.name === "portable-pty") {
        errors.push(`${unit}: keep "portable-pty" inside the local agent`);
      } else if (unit === agent && !agentDependencies.has(dep.name)) {
        if (dep.name === "dunce" && dep.target === "cfg(windows)" && !dep.kind) continue;
        if (dep.name === "rustix" && dep.target === "cfg(unix)" && !dep.kind) continue;
        // Only IPC types opt in to Specta. Tauri stays in the host.
        if (dep.name === "specta" && dep.optional && !dep.kind) continue;
        if (dep.kind === "dev" && ["tempfile", "serde_json"].includes(dep.name)) continue;
        errors.push(`${unit}: keep "${dep.name}" outside the local agent`);
      }
    }
  }
  for (const unit of missing) errors.push(`${unit}: missing Cargo workspace member`);
  return errors;
}
