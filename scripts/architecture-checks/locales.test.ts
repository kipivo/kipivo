import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseSync, Visitor } from "oxc-parser";
import { test } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const languages = ["en", "zh-CN"];
const catalogs = ["common", "desktop", "native", "web"];

function messageKeys(text: string, file: string) {
  const data: unknown = JSON.parse(text);
  // JSON.parse keeps only the last occurrence of a duplicate member.
  const { program } = parseSync("catalog.js", `(${text})`);
  new Visitor({
    ObjectExpression({ properties }) {
      const seen = new Set<string>();
      for (const prop of properties) {
        assert(prop.type === "Property" && prop.key.type === "Literal");
        const key = String(prop.key.value);
        assert(key && !key.includes("."), `${file}: use nested groups for ${key}`);
        assert(!seen.has(key), `${file}: duplicate key ${key}`);
        seen.add(key);
      }
    },
  }).visit(program);

  function visit(value: unknown, key: string): string[] {
    if (typeof value === "string") {
      assert(value.trim(), `${file}: empty message at ${key}`);
      if (file.endsWith("/common.json")) {
        assert(
          !key.includes(".") && !/[{}]|%[a-z]/i.test(value),
          `${file}: expected a static label at ${key}`,
        );
      }
      return [key];
    }
    assert(value && typeof value === "object", `${file}: expected messages at ${key}`);
    const entries = Object.entries(value);
    assert(entries.length, `${file}: empty group at ${key}`);
    return entries.flatMap(([name, child]) => visit(child, key ? `${key}.${name}` : name));
  }
  return visit(data, "").sort();
}

test("catalogs reject ambiguous keys and empty translations", () => {
  assert.throws(() => messageKeys('{"a":{"b":"1","b":"2"}}', "example"), /duplicate key b/);
  assert.throws(() => messageKeys('{"a":"  "}', "example"), /empty message at a/);
  assert.throws(() => messageKeys('{"a.b":"text"}', "example"), /nested groups/);
  assert.throws(() => messageKeys('{"a":"{count}"}', "en/common.json"), /static label/);
});

test("the root catalogs have matching keys and distinct runtime scopes", () => {
  const dir = path.join(root, "locales");
  const files = globSync("**/*.json", { cwd: dir }).map((file) => file.split(path.sep).join("/"));
  assert.deepEqual(
    files.sort(),
    languages.flatMap((l) => catalogs.map((c) => `${l}/${c}.json`)),
  );
  for (const catalog of catalogs) {
    const [base, translated] = languages.map((locale) => {
      const file = `locales/${locale}/${catalog}.json`;
      const keys = messageKeys(read(file), file);
      if (catalog === "web") assert(!keys.some((key) => /^common(?:\.|$)/.test(key)), file);
      if (catalog === "native")
        assert(
          keys.every((key) => /^(Native|Tray|Schedule)\./.test(key)),
          file,
        );
      return keys;
    });
    assert.deepEqual(translated, base, catalog);
  }
});

// Track literal keys (including typed dynamic choices), property accesses and destructuring.
// A repeated leaf name can have multiple consumers. Only report keys with no evidence of use.
function references(files: string[]) {
  const used = new Set<string>();
  const visitor = new Visitor({
    Literal({ value }) {
      if (typeof value === "string") used.add(value);
    },
    MemberExpression({ property }) {
      if (property.type === "Identifier") used.add(property.name);
    },
    ObjectPattern({ properties }) {
      for (const prop of properties) {
        if (prop.type === "Property" && prop.key.type === "Identifier") used.add(prop.key.name);
      }
    },
    TemplateLiteral({ expressions, quasis }) {
      if (!expressions.length && quasis[0]?.value.cooked) used.add(quasis[0].value.cooked);
    },
  });
  for (const file of files) visitor.visit(parseSync(file, read(file)).program);
  return used;
}

test("catalogs do not retain unreferenced UI labels", () => {
  const shared = references(["apps/desktop/src/i18n/index.ts"]);
  for (const app of ["desktop", "web"]) {
    const files = globSync(`apps/${app}/src/**/*.{ts,tsx}`, {
      cwd: root,
      exclude: ["**/*.test.*", "**/*.gen.ts", "**/i18n/**", "**/test-support/**"],
    });
    if (app === "web") files.push("packages/i18n/src/preferences.ts");
    const used = references(files);
    for (const key of used) if (key.startsWith("common.")) shared.add(key.slice(7));
    const file = `locales/en/${app}.json`;
    const missing = messageKeys(read(file), file).filter((key) => {
      // The Go host supplies these codes at runtime.
      if (app === "desktop" && /^(accountStatus|errors|taskState)\./.test(key)) return false;
      return !used.has(key) && !used.has(key.split(".").at(-1)!);
    });
    assert.deepEqual(missing, [], file);
  }
  const common = "locales/en/common.json";
  assert.deepEqual(
    messageKeys(read(common), common).filter((key) => !shared.has(key)),
    [],
    common,
  );
});
