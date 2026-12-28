import { realpathSync } from "node:fs";
import path from "node:path";
import enhancedResolve from "enhanced-resolve";

const resolve = enhancedResolve.create.sync({
  extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"],
  extensionAlias: {
    ".js": [".ts", ".tsx", ".js"],
    ".jsx": [".tsx", ".jsx"],
    ".mjs": [".mts", ".mjs"],
    ".cjs": [".cts", ".cjs"],
  },
});

export function resolveLocalImport(file: string, spec: string) {
  const dir = path.dirname(file);
  const [request = ""] = spec.split(/[?#]/, 1);
  try {
    const resolved = resolve(dir, request);
    if (resolved) return realpathSync.native(resolved);
  } catch (error) {
    // TypeScript reports missing files. Still check the intended path against the boundary.
    if (!(error instanceof Error) || !error.message.startsWith("Can't resolve")) throw error;
  }
  return path.resolve(dir, request);
}
