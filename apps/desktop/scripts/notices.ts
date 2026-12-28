import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { notices, rustNotices } from "../../../scripts/workspace/artifacts.js";
import { GoPurpose, planGo, readGoRoot, runGo } from "./lib/go.js";
import { resolveDesktopTarget } from "./lib/target.js";

interface PackageLicense {
  name: string;
  versions: string[];
  paths: string[];
  license: string;
  author?: string;
}

interface GoModules {
  modules: string;
  root: string;
}

const root = fileURLToPath(new URL("../../../", import.meta.url));
const react = join(root, "packages/ui/node_modules/react");

async function jsNotices(filter: string) {
  const list: Record<string, PackageLicense[]> = JSON.parse(
    execFileSync("bun", ["pm", "licenses", "--prod", "--json", "--long", "--filter", filter], {
      encoding: "utf8",
      maxBuffer: 8 << 20,
    }),
  );
  const entries = Object.values(list).flat();
  const sections = [];
  // Some npm tarballs declare a license in package.json without including a file.
  const aws = entries.find((e) => e.name === "@aws-sdk/core")?.paths[0];
  const standard: Record<string, string | undefined> = {
    MIT: (await notices(react)).split("Permission is hereby granted")[1],
    ...(aws ? { "Apache-2.0": await notices(aws) } : {}),
  };
  for (const { name, versions, paths, license, author } of entries) {
    const texts = new Set<string>();
    for (const dir of paths) {
      let body = await notices(dir);
      if (!body && standard[license] && author) {
        const terms =
          license === "MIT" ? "Permission is hereby granted" + standard.MIT : standard[license];
        body = "Copyright (c) " + author + "\n\n" + terms;
      }
      if (!body) throw new Error("License text missing for " + name);
      texts.add(body);
    }
    sections.push([name + " " + versions.join(", ") + " (" + license + ")", ...texts].join("\n\n"));
  }
  return sections.sort();
}

function desktopModules(cwd: string): GoModules {
  const target = resolveDesktopTarget();
  const format =
    "{{if and .Module (not .Module.Main)}}{{.Module.Path}} {{.Module.Version}}|{{.Module.Dir}}{{end}}";
  const modules = runGo(
    planGo({ target, purpose: GoPurpose.CHECK, args: ["list", "-deps", "-f", format, "."] }),
    { capture: true, cwd },
  ).trim();
  return { modules, root: readGoRoot({ target }) };
}

async function goNotices({ modules, root }: GoModules) {
  // Homebrew installs LICENSE one level above its libexec GOROOT.
  const terms = await readFile(join(root, "LICENSE"), "utf8").catch((error) => {
    if (error.code !== "ENOENT" || !root.endsWith("/libexec")) throw error;
    return readFile(join(root, "..", "LICENSE"), "utf8");
  });
  const sections = ["Go\n\n" + terms];
  for (const item of new Set(modules.split(/\r?\n/).filter(Boolean))) {
    const [name, dir] = item.split("|");
    if (!name || !dir) throw new Error("Invalid Go module license entry");
    const body = await notices(dir);
    if (!body) throw new Error("License text missing for " + name);
    sections.push(name + "\n\n" + body);
  }
  return sections.sort();
}

export async function writeNotices(dir: string, { host }: { host: string }) {
  await mkdir(dir, { recursive: true });
  const entries = [
    ...(await goNotices(desktopModules(host))),
    ...(await rustNotices("kipivo-core", resolveDesktopTarget().rustTriple)),
    ...(await jsNotices("desktop")),
  ];
  await writeFile(
    join(dir, "THIRD-PARTY.txt"),
    entries.join("\n\n" + "=".repeat(72) + "\n\n") + "\n",
  );
}
