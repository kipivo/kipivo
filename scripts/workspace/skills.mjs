import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { globSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const { version, skills } = JSON.parse(readFileSync(path.join(root, "skills-lock.json"), "utf8"));
const project = [
  "kipivo-api",
  "kipivo-desktop",
  "kipivo-i18n",
  "kipivo-node-tooling",
  "kipivo-web",
];

function checkLink(file, target) {
  const fullPath = path.join(root, file);
  const symlink = lstatSync(fullPath).isSymbolicLink();
  // Git may check out symlinks as plain files on Windows.
  assert(symlink || process.platform === "win32", `${file} must be a relative symlink`);
  const text = symlink ? readlinkSync(fullPath) : readFileSync(fullPath, "utf8").trim();
  assert.equal(text.replaceAll("\\", "/"), target, `Point ${file} at ${target}`);
}

// The Skills CLI v2 hashes each sorted path, normalized byte length and file content.
function skillHash(dir) {
  const hash = createHash("sha256");
  const files = globSync("**/*", { cwd: dir, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => {
      assert(entry.isFile(), `Unexpected link in ${dir}`);
      const relative = path.relative(dir, path.join(entry.parentPath, entry.name));
      return Buffer.from(relative.split(path.sep).join("/"));
    })
    .sort(Buffer.compare);
  for (const file of files) {
    const bytes = readFileSync(path.join(dir, file.toString()));
    const content = bytes.includes(0)
      ? bytes
      : Buffer.from(bytes.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
    hash.update(file).update(`\0${content.length}\0`).update(content);
  }
  return hash.digest("hex");
}

assert.equal(version, 2, "Expected a version 2 skills lockfile");
checkLink(".cursor/skills", "../.agents/skills");
// Only check repository skills. pnpm installs additional dependency skills on supported systems.
for (const name of [...project, ...Object.keys(skills)]) {
  assert.match(name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  const dir = path.join(root, ".agents/skills", name);
  const source = readFileSync(path.join(dir, "SKILL.md"), "utf8").replaceAll("\r\n", "\n");
  const header = source.match(/^---\n([\s\S]+?)\n---\n/)?.[1] ?? "";
  assert.equal(
    header.match(/^name: (.+)$/m)?.[1],
    name,
    `Check the skill name in ${name}/SKILL.md`,
  );
  assert.match(header, /^description: \S/m, `Describe when to use ${name}`);
  checkLink(`.claude/skills/${name}`, `../../.agents/skills/${name}`);

  if (project.includes(name)) {
    assert(!skills[name], `Track ${name} directly in Git`);
    const metadata = readFileSync(path.join(dir, "agents/openai.yaml"), "utf8");
    assert(metadata.includes(`$${name}`), `Use $${name} in the skill's default prompt`);
    continue;
  }
  const pin = skills[name];
  assert.equal(pin.sourceType, "github");
  assert.match(pin.source, /^[\w.-]+\/[\w.-]+$/);
  assert.match(pin.commit, /^[a-f0-9]{40}$/);
  assert.match(pin.skillPath, /^skills\/[\w.-]+\/SKILL\.md$/);
  assert.equal(
    skillHash(dir),
    pin.computedHash,
    `Restore the pinned contents of ${name} or update its lock entry`,
  );
}
console.log("Skill checks passed.");
