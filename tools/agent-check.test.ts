import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { parse } from "yaml";
import { commands, detectScope } from "./agent-check";

test("staged, unstaged and untracked paths include shared packages and consumers", () => {
  expect(detectScope("M  packages/ui/src/theme.css\0?? apps/desktop/src/新 页面.tsx\0")).toBe(
    "desktop",
  );
  expect(
    detectScope(" D packages/auth/src/client.ts\0?? packages/db/drizzle/new/migration.sql\0"),
  ).toBe("api");
  expect(detectScope("?? packages/email/src/env.ts\0")).toBe("api");
  expect(detectScope(" M README.md\0 M apps/api/src/app.ts\0")).toBe("api");
  expect(detectScope("?? .agents/skills/kipivo-api/agents/openai.yaml\0")).toBe("docs");
});

test("cross-workspace moves, unknown inputs and clean trees use the full gate", () => {
  expect(detectScope("D  apps/api/src/a.ts\0A  apps/desktop/src/a.ts\0")).toBe("full");
  expect(detectScope(" M bun.lock\0")).toBe("full");
  expect(detectScope("?? packages/new/src/index.ts\0")).toBe("full");
  expect(detectScope("")).toBe("full");
  expect(commands("full")).toEqual([["check"]]);
});

test("scoped checks build their own targets without applying migrations", () => {
  expect(commands("desktop").flat()).toContain("build:web");
  expect(commands("api").flat()).toContain("build:api");
  expect(commands("api").flat()).toContain("db:check");
  expect(commands("api").flat()).not.toContain("db:migrate");
});

for (const name of ["kipivo-api", "kipivo-desktop"]) {
  test(`${name} skill metadata resolves to the same skill`, async () => {
    const dir = `${import.meta.dirname}/../.agents/skills/${name}`;
    const skill = await readFile(`${dir}/SKILL.md`, "utf8");
    const header = skill.split(/^---\r?$/m)[1];
    if (!header) throw new Error("Missing skill frontmatter");
    expect(parse(header)).toMatchObject({
      name,
      description: expect.stringMatching(/\S/),
    });
    const ui = parse(await readFile(`${dir}/agents/openai.yaml`, "utf8"));
    expect(ui).toMatchObject({
      interface: { default_prompt: expect.stringContaining(`$${name}`) },
    });
  });
}
