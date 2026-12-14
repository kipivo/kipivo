import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve, relative, isAbsolute } from "node:path";
import { createRequire } from "node:module";
import { PiSourceSchema, type PiSource } from "@kipivo/protocol/domain";
import { z } from "zod";
import { digest, ensure } from "../shared/text-safety.js";
import { webPackage, webTools, type PiPackage } from "./pi-host.js";

export const installation = z.object({
  id: z.string().uuid(),
  root: z.string(),
  entry: z.string(),
  kind: z.enum(["extension", "stdio"]),
  version: PiSourceSchema.shape.version,
  tools: PiSourceSchema.shape.tools,
  skills: z
    .array(PiSourceSchema.shape.skills.element.extend({ body: z.string().max(6000) }))
    .max(32),
});
export function confined(root: string, path: string) {
  const resolved = realpathSync(resolve(root, path));
  const rel = relative(root, resolved);
  ensure(!rel.startsWith("..") && !isAbsolute(rel));
  return resolved;
}
export type PiItem = { source: PiSource; pkg: PiPackage; bodies: Record<string, string> };
const version: string = createRequire(import.meta.url)("pi-web-access/package.json").version;
const web: PiItem = {
  source: {
    key: "web",
    kind: "web",
    version,
    revision: digest("web-v1", version, webTools()),
    skills: [],
    tools: webTools(),
  },
  pkg: webPackage,
  bodies: {},
};
export function packages(stateDir: string) {
  const items = [web];
  const dir = join(stateDir, "pi-packages");
  if (!existsSync(dir)) return items;
  for (const file of readdirSync(dir).sort()) {
    if (!/^[a-zA-Z0-9_-]{1,60}\.json$/.test(file)) continue;
    try {
      const data = installation.parse(JSON.parse(readFileSync(join(dir, file), "utf8")));
      const base = realpathSync(join(dir, data.id));
      const source = PiSourceSchema.parse({
        ...data,
        key: "pkg_" + file.slice(0, -5),
        revision: digest(data),
      });
      const pkg = {
        root: confined(base, data.root),
        entry: confined(base, data.entry),
        kind: data.kind,
      };
      items.push({
        source,
        pkg,
        bodies: Object.fromEntries(data.skills.map((s) => [s.name, s.body])),
      });
    } catch {
      // A missing or damaged installation is never offered.
      continue;
    }
  }
  return items;
}
