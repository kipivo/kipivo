import assert from "node:assert/strict";
import { test } from "vitest";
import type { FilePage } from "../../bindings.gen.js";
import { extendFilePage } from "./file-page.js";

function page(paths: string[], next?: number): FilePage {
  return {
    entries: paths.map((path) => ({ path })),
    limited: false,
    more: next !== undefined,
    next,
    cursor: next ? `prefix-${next}` : undefined,
  };
}

test("a changed prefix replaces all old rows and catches up using raw offsets", async () => {
  const old = { ...page(["old"], 200), cursor: "old-prefix", limited: true };
  const pages = [
    { ...page(["first"], 100), reset: true },
    page(["second"], 200),
    page(["third"], 300),
  ];
  const requests: [number, string | undefined][] = [];
  const combined = await extendFilePage(old, async (offset, cursor) => {
    requests.push([offset, cursor]);
    const response = pages.shift();
    assert.ok(response);
    return response;
  });
  assert.deepEqual(requests, [
    [200, "old-prefix"],
    [100, "prefix-100"],
    [200, "prefix-200"],
  ]);
  assert.deepEqual(combined, page(["first", "second", "third"], 300));
});

test("a directory changing on every continuation leaves a usable first page", async () => {
  let loads = 0;
  const result = await extendFilePage(page(["old"], 100), async () => {
    loads++;
    return { ...page([`refresh ${loads}`], 100), reset: true };
  });
  assert.equal(loads, 2);
  assert.equal(result.next, 100);
  assert.deepEqual(result.entries, [{ path: "refresh 2" }]);
});

test("a partial page advances by the number of candidates even if every entry was filtered", async () => {
  const result = await extendFilePage(
    { ...page([], 100), limited: true },
    async (offset, cursor) => {
      assert.equal(offset, 100);
      assert.equal(cursor, "prefix-100");
      return page(["last"]);
    },
  );
  assert.deepEqual(result, { ...page(["last"]), limited: true });
});
