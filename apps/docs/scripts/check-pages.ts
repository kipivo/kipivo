import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// Nitro creates this entry after type checking, during the production build.
const entry = new URL("../.output/server/_ssr/ssr.mjs", import.meta.url);
const { default: app }: { default: { fetch(request: Request): Promise<Response> } } = await import(
  entry.href
);
assert.equal(typeof app?.fetch, "function", "Missing Docs SSR fetch handler");

const content = fileURLToPath(new URL("../content/docs/", import.meta.url));
const pages = new Map<string, Set<string>>([["/", new Set()]]);
for (const file of new Bun.Glob("**/*.mdx").scanSync({ cwd: content, onlyFiles: true })) {
  const slug = file
    .replaceAll("\\", "/")
    .replace(/\.mdx$/, "")
    .replace(/(^|\/)index$/, "");
  const path = ("/docs/" + slug).replace(/\/$/, "");
  assert(!pages.has(path), `Two articles resolve to ${path}`);
  pages.set(path, new Set());
}
assert(pages.has("/docs"), "Missing documentation index");

const links: { from: string; target: URL }[] = [];
// Check the first response before hydration can repair a missing stylesheet or link.
for (const [path, ids] of pages) {
  const url = new URL(path, "http://localhost");
  const response = await app.fetch(new Request(url, { headers: { accept: "text/html" } }));
  assert.equal(response.status, 200, `Failed to render ${path}`);

  const styles = new Set<string>();
  const rewriter = new HTMLRewriter()
    .on('link[rel="stylesheet"][href]', {
      element(link) {
        const href = new URL(link.getAttribute("href")!, url);
        if (href.origin === url.origin) styles.add(href.pathname);
      },
    })
    .on("[id]", {
      element(node) {
        ids.add(node.getAttribute("id")!);
      },
    })
    .on("a[href]", {
      element(link) {
        const target = new URL(link.getAttribute("href")!, url);
        if (target.origin === url.origin && /^\/docs(?:\/|$)/.test(target.pathname)) {
          links.push({ from: path, target });
        }
      },
    });
  await rewriter.transform(response).text();
  assert.ok(styles.size, `No local stylesheet in the initial HTML for ${path}`);
  for (const href of styles) {
    const file = await stat(new URL(`../.output/public${href}`, import.meta.url));
    assert.ok(file.isFile() && file.size > 0, `Invalid stylesheet for ${path}: ${href}`);
  }
}

for (const { from, target } of links) {
  const ids = pages.get(target.pathname.replace(/\/$/, ""));
  assert(ids, `Missing page ${target.pathname} linked from ${from}`);
  if (target.hash) {
    assert(
      ids.has(decodeURIComponent(target.hash.slice(1))),
      `Missing section ${target.pathname}${target.hash} linked from ${from}`,
    );
  }
}
console.log(
  `Verified ${pages.size} server-rendered pages, their styles and ${links.length} local docs links.`,
);
