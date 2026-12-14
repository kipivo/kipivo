// Operator-only installer. The RPC surface cannot install code or select a command.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve, dirname } from "node:path";
import { installation, confined, packages } from "./pi-packages.js";
import { piHost } from "./pi-host.js";
import { ensure } from "../shared/text-safety.js";

const [stateDir, action, key, kind, spec, bin] = process.argv.slice(2);
if (!stateDir || !action)
  throw Error(
    "pi <stateDir> list | install/update <id> extension/stdio <dir|npm:name@x.y.z> [bin] | remove <id>",
  );
const dir = resolve(stateDir, "pi-packages");
mkdirSync(dir, { recursive: true, mode: 0o700 });
async function run() {
  if (action === "list") {
    for (const { source: s } of packages(dirname(dir)))
      console.log(
        s.key,
        s.version,
        s.tools.map((t) => t.name),
        s.skills.map((t) => t.name),
      );
    return;
  }
  ensure(key && /^[a-zA-Z0-9_-]{1,60}$/.test(key));
  const file = join(dir, key + ".json");
  const old = existsSync(file)
    ? installation.parse(JSON.parse(readFileSync(file, "utf8")))
    : undefined;
  ensure(action === "install" ? !old : old);
  if (action === "remove") {
    rmSync(file);
  } else {
    ensure(
      (action === "install" || action === "update") &&
        spec &&
        (kind === "extension" || kind === "stdio"),
    );
    const id = randomUUID(),
      stage = join(dir, id);
    mkdirSync(stage, { mode: 0o700 });
    try {
      const base = realpathSync(stage);
      let root: string;
      if (spec.startsWith("npm:")) {
        const match = /^npm:((?:@[a-z0-9_-]+\/)?[a-z0-9][a-z0-9._-]*)@(\d+\.\d+\.\d+)$/.exec(spec);
        ensure(match);
        writeFileSync(join(base, "package.json"), '{"private":true}');
        execFileSync(
          "npm",
          ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--save-exact", spec.slice(4)],
          { cwd: base, stdio: "inherit" },
        );
        root = confined(base, join("node_modules", match[1]!));
      } else {
        root = join(base, "package");
        cpSync(realpathSync(spec), root, {
          recursive: true,
          filter: (path) => {
            if (/[/\\](?:node_modules|\.git|\.env.*)$/.test(path)) return false;
            ensure(!lstatSync(path).isSymbolicLink());
            return true;
          },
        });
      }
      const manifest = JSON.parse(readFileSync(confined(root, "package.json"), "utf8"));
      const entry =
        kind === "stdio"
          ? confined(
              root,
              bin ?? (typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.[key]),
            )
          : root;
      const { catalog } = await piHost({ kind, root: base, entry }, AbortSignal.timeout(30000));
      ensure(catalog && (catalog.tools.length || catalog.skills.length));
      const data = installation.parse({
        ...catalog,
        id,
        kind,
        root: ".",
        entry: relative(base, entry),
        version: manifest.version,
      });
      const temp = join(base, "installation.json");
      writeFileSync(temp, JSON.stringify(data), { mode: 0o600 });
      renameSync(temp, file);
      console.log(key, data.version, "installed. Review permissions in the Bot extension center.");
    } catch (error) {
      rmSync(stage, { recursive: true, force: true });
      throw error;
    }
  }
  if (old) rmSync(join(dir, old.id), { recursive: true, force: true });
}
await run();
