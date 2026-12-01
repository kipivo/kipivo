import assert from "node:assert/strict";
import { beforeAll, describe, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const appDir = dirname(dirname(fileURLToPath(import.meta.url)));
const clientDir = join(appDir, "dist", "client");
const slugs = [
  "",
  "quickstart",
  "runner",
  "approvals",
  "integrations",
  "self-hosting",
  "cli",
  "architecture",
];

beforeAll(() => {
  const result = Bun.spawnSync(["bun", "run", "build"], {
    cwd: appDir,
    env: {
      ...process.env,
      NODE_ENV: "production",
      KIPIVO_DOCS_URL: "https://docs.kipivo.com",
      KIPIVO_PUBLIC_URL: "https://kipivo.com",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  assert.equal(
    result.exitCode,
    0,
    `docs build failed:\n${result.stdout.toString()}\n${result.stderr.toString()}`,
  );
}, 120_000);

describe("docs static build output", () => {
  test("prerenders root redirect, robots.txt, sitemap.xml, and static search index", () => {
    const rootHtml = readFileSync(join(clientDir, "index.html"), "utf8");
    assert.ok(rootHtml.includes('http-equiv="refresh"'));
    assert.ok(rootHtml.includes('href="/en"'));
    assert.ok(rootHtml.includes('href="/zh"'));

    const robots = readFileSync(join(clientDir, "robots.txt"), "utf8");
    assert.ok(robots.includes("Allow: /"));
    assert.ok(robots.includes("Sitemap: https://docs.kipivo.com/sitemap.xml"));

    const sitemap = readFileSync(join(clientDir, "sitemap.xml"), "utf8");
    assert.equal(sitemap.match(/<loc>/g)?.length, slugs.length * 2);
    for (const lang of ["en", "zh"]) {
      for (const slug of slugs) {
        const suffix = slug ? `/${slug}` : "";
        assert.ok(sitemap.includes(`<loc>https://docs.kipivo.com/${lang}${suffix}</loc>`));
      }
    }

    const searchIndex = JSON.parse(readFileSync(join(clientDir, "search.json"), "utf8")) as {
      type: string;
      i18n?: boolean;
      internalDocumentIDStore?: { internalIdToId?: string[] };
    };
    assert.equal(searchIndex.type, "advanced");
    assert.equal(searchIndex.i18n, true);
    const ids = searchIndex.internalDocumentIDStore?.internalIdToId ?? [];
    assert.ok(ids.some((id) => id.startsWith("/en/quickstart")));
    assert.ok(ids.some((id) => id.startsWith("/zh/quickstart")));
  });

  test("prerenders localized HTML with canonical and hreflang metadata for every doc page", () => {
    for (const lang of ["en", "zh"]) {
      for (const slug of slugs) {
        const filePath = slug
          ? join(clientDir, lang, slug, "index.html")
          : join(clientDir, lang, "index.html");
        const html = readFileSync(filePath, "utf8");
        const suffix = slug ? `/${slug}` : "";
        assert.ok(html.includes(`<html lang="${lang}"`), `${lang}${suffix} missing html lang`);
        assert.ok(
          html.includes(`<link rel="canonical" href="https://docs.kipivo.com/${lang}${suffix}"`),
          `${lang}${suffix} missing canonical`,
        );
        assert.ok(
          html.includes(`hrefLang="en" href="https://docs.kipivo.com/en${suffix}"`),
          `${lang}${suffix} missing en alternate`,
        );
        assert.ok(
          html.includes(`hrefLang="zh" href="https://docs.kipivo.com/zh${suffix}"`),
          `${lang}${suffix} missing zh alternate`,
        );
        assert.ok(
          html.includes(`hrefLang="x-default" href="https://docs.kipivo.com/en${suffix}"`),
          `${lang}${suffix} missing x-default alternate`,
        );
      }
    }

    const enHome = readFileSync(join(clientDir, "en", "index.html"), "utf8");
    assert.ok(enHome.includes("Introduction"));
    const zhHome = readFileSync(join(clientDir, "zh", "index.html"), "utf8");
    assert.ok(zhHome.includes("简介"));
  });

  test("emits static server function cache payloads for client-side navigation", () => {
    const cacheDir = join(clientDir, "__tsr", "staticServerFnCache");
    const files = readdirSync(cacheDir).filter((name) => name.endsWith(".json"));
    assert.equal(files.length, slugs.length * 2);
  });
});
