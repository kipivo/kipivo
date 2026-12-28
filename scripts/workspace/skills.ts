import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, globSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";

const defaultRoot = path.resolve(import.meta.dirname, "../..");

function checkLink(root: string, file: string, target: string) {
  const fullPath = path.join(root, file);
  const symlink = lstatSync(fullPath).isSymbolicLink();
  // Git may check out symlinks as plain files on Windows.
  assert(symlink || process.platform === "win32", `${file} must be a relative symlink`);
  const text = symlink ? readlinkSync(fullPath) : readFileSync(fullPath, "utf8").trim();
  assert.equal(text.replaceAll("\\", "/"), target, `Point ${file} at ${target}`);
}

// The Skills CLI v2 hashes each sorted path, normalized byte length and file content.
function skillHash(dir: string) {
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

// Follow only this skill's guides. Check that links into the rest of the repo
// exist without walking unrelated documentation or third-party skills.
export function checkSkillLinks(dir: string) {
  const guides = new Set(globSync("references/**/*.md", { cwd: dir }));
  const pending = ["SKILL.md"];
  while (pending.length) {
    const file = pending.pop()!;
    const source = readFileSync(path.join(dir, file), "utf8");
    for (const [, link] of source.matchAll(/\]\(([^)]+)\)/g)) {
      const [relative] = link!.split("#");
      if (!relative || /^[a-z][a-z\d+.-]*:/i.test(relative)) continue;
      const target = path.join(path.dirname(file), relative);
      assert(
        existsSync(path.join(dir, target)),
        `${path.basename(dir)}/${file} links to missing ${relative}`,
      );
      if (guides.delete(target)) pending.push(target);
    }
  }
  assert(!guides.size, `Unreachable guides in ${path.basename(dir)}: ${[...guides].join(", ")}`);
}

function projectSkills(root: string) {
  // Project sources live separately from pinned imports and postinstall-managed aliases.
  const project = readdirSync(path.join(root, "skills"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const guide = readFileSync(path.join(root, "AGENTS.md"), "utf8");
  const listed = Array.from(
    guide.matchAll(/\.\/skills\/(kipivo-[a-z0-9-]+)\/SKILL\.md/g),
    (match) => match[1],
  );
  assert.deepEqual(
    project,
    listed.sort(),
    "Keep project skill entries in AGENTS.md in sync with skills/",
  );

  // Only the kipivo- namespace belongs to this project. Ignore dependency aliases.
  for (const directory of [".agents/skills", ".claude/skills"]) {
    const aliases = readdirSync(path.join(root, directory)).filter((name) =>
      name.startsWith("kipivo-"),
    );
    assert.deepEqual(
      aliases.sort(),
      project,
      `Keep project aliases in ${directory} in sync with skills/`,
    );
  }

  return project;
}

function checkSkillHeader(dir: string, name: string) {
  const source = readFileSync(path.join(dir, "SKILL.md"), "utf8").replaceAll("\r\n", "\n");
  const header = source.match(/^---\n([\s\S]+?)\n---\n/)?.[1] ?? "";
  const frontmatter = parseYaml(header) ?? {};
  assert.equal(frontmatter.name, name, `Check the skill name in ${name}/SKILL.md`);
  assert(
    typeof frontmatter.description === "string" && frontmatter.description.trim().length > 0,
    `Describe when to use ${name}`,
  );
}

function checkProjectSkill(dir: string, name: string) {
  checkSkillLinks(dir);
  const metadata = parseYaml(readFileSync(path.join(dir, "agents/openai.yaml"), "utf8")) ?? {};
  const defaultPrompt = metadata.interface?.default_prompt;
  assert(
    typeof defaultPrompt === "string" && defaultPrompt.includes(`$${name}`),
    `Use $${name} in the skill's default prompt`,
  );
}

interface SkillPin {
  sourceType: string;
  source: string;
  commit: string;
  skillPath: string;
  computedHash: string;
}

function checkPinnedSkill(dir: string, name: string, pin: SkillPin) {
  assert.equal(pin.sourceType, "github");
  assert.match(pin.source, /^[\w.-]+\/[\w.-]+$/);
  assert.match(pin.commit, /^[a-f0-9]{40}$/);
  // Some trusted skill repositories keep their package under a plugin folder
  // while still exposing a conventional `skills/<name>/SKILL.md` entry.
  assert.match(pin.skillPath, /^(?:[\w.-]+\/)*skills\/[\w.-]+\/SKILL\.md$/);
  assert.equal(
    skillHash(dir),
    pin.computedHash,
    `Restore the pinned contents of ${name} or update its lock entry`,
  );
}

export function runSkillChecks(root = defaultRoot) {
  const { version, skills } = JSON.parse(readFileSync(path.join(root, "skills-lock.json"), "utf8"));
  assert.equal(version, 2, "Expected a version 2 skills lockfile");
  checkLink(root, ".cursor/skills", "../.agents/skills");
  const project = projectSkills(root);
  // Ignore dependency aliases created locally by postinstall.
  for (const name of [...project, ...Object.keys(skills)]) {
    assert.match(name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    const local = project.includes(name);
    const dir = path.join(root, local ? "skills" : ".agents/skills", name);
    checkSkillHeader(dir, name);
    checkLink(root, `.claude/skills/${name}`, `../../.agents/skills/${name}`);
    if (local) {
      assert(!skills[name], `Track ${name} directly in Git`);
      checkLink(root, `.agents/skills/${name}`, `../../skills/${name}`);
      checkProjectSkill(dir, name);
    } else {
      checkPinnedSkill(dir, name, skills[name]);
    }
  }
  console.log("Skill checks passed.");
}

if (import.meta.main) runSkillChecks();
