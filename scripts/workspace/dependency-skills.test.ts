import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";
import { syncDependencySkills } from "./dependency-skills.js";

test("syncs allowlisted package skills, removes stale node_modules links, and preserves tracked skills", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "kipivo-dep-skills-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));

  mkdirSync(path.join(root, "apps/web/node_modules/@voidmix/ui/skills/voidmix-ui"), {
    recursive: true,
  });
  writeFileSync(
    path.join(root, "apps/web/package.json"),
    JSON.stringify({ name: "web", private: true }),
  );
  writeFileSync(
    path.join(root, "apps/web/node_modules/@voidmix/ui/package.json"),
    JSON.stringify({ name: "@voidmix/ui", version: "0.7.0" }),
  );
  writeFileSync(
    path.join(root, "apps/web/node_modules/@voidmix/ui/skills/voidmix-ui/SKILL.md"),
    "---\nname: voidmix-ui\ndescription: UI skill\n---\n",
  );

  // Tracked skill that must never be overwritten
  mkdirSync(path.join(root, ".agents/skills/orpc"), { recursive: true });
  writeFileSync(path.join(root, ".agents/skills/orpc/SKILL.md"), "tracked");
  mkdirSync(path.join(root, "apps/web/node_modules/@voidmix/ui/skills/orpc"), {
    recursive: true,
  });
  writeFileSync(
    path.join(root, "apps/web/node_modules/@voidmix/ui/skills/orpc/SKILL.md"),
    "untracked",
  );

  // Stale broken link from old node_modules/.pnpm store
  mkdirSync(path.join(root, ".claude/skills"), { recursive: true });
  symlinkSync(
    "../../node_modules/.pnpm/old/skills/stale-skill",
    path.join(root, ".agents/skills/stale-skill"),
  );

  const linked = syncDependencySkills({
    root,
    packages: [{ pkg: "@voidmix/ui", from: "apps/web" }],
  });

  assert.deepEqual(linked, ["voidmix-ui"]);
  assert.equal(existsSync(path.join(root, ".agents/skills/stale-skill")), false);
  assert.equal(
    lstatSync(path.join(root, ".agents/skills/stale-skill"), { throwIfNoEntry: false }),
    undefined,
  );
  assert.equal(lstatSync(path.join(root, ".agents/skills/voidmix-ui")).isSymbolicLink(), true);
  assert.match(
    readlinkSync(path.join(root, ".agents/skills/voidmix-ui")).replaceAll("\\", "/"),
    /node_modules\/@voidmix\/ui\/skills\/voidmix-ui$/,
  );
  assert.equal(
    readlinkSync(path.join(root, ".claude/skills/voidmix-ui")).replaceAll("\\", "/"),
    "../../.agents/skills/voidmix-ui",
  );
  assert.equal(lstatSync(path.join(root, ".agents/skills/orpc")).isSymbolicLink(), false);
});
