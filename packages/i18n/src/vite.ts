import { paraglideVitePlugin } from "@inlang/paraglide-js";
import { fileURLToPath } from "node:url";
import type { PluginOption } from "vite";

export function paraglide(): PluginOption {
  return paraglideVitePlugin({
    project: fileURLToPath(new URL("../project.inlang", import.meta.url)),
    outdir: fileURLToPath(new URL("../generated", import.meta.url)),
    // Turbo compiles physical modules for Metro and Bun. Vite watches the same catalog.
    outputStructure: "message-modules",
  });
}
