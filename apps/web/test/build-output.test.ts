import { afterAll, beforeAll, test } from "bun:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { verifyClientCss } from "../../../scripts/verify-client-css";

const webDirectory = join(import.meta.dir, "..");
const clientDirectory = join(webDirectory, ".output/public");
let origin: URL;
let server: Bun.Subprocess | undefined;

function request(path: string) {
  return fetch(new URL(path, origin), {
    redirect: "manual",
    signal: AbortSignal.timeout(2000),
  });
}

beforeAll(async () => {
  const listener = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  origin = listener.url;
  const port = String(listener.port);
  await listener.stop(true);

  server = Bun.spawn([process.execPath, "./.output/server/index.mjs"], {
    cwd: webDirectory,
    env: { NODE_ENV: "production", HOST: "127.0.0.1", PORT: port },
    stdout: "inherit",
    stderr: "inherit",
  });
  const deadline = Date.now() + 10_000;
  while (server.exitCode === null && Date.now() < deadline) {
    const response = await request("/healthz").catch(() => undefined);
    if (response) {
      await response.body?.cancel();
      return;
    }
    await Bun.sleep(50);
  }
  throw new Error("Nitro server did not start", { cause: server.exitCode });
}, 15_000);

afterAll(async () => {
  server?.kill();
  await server?.exited;
}, 10_000);

test("Web output contains production CSS", async () => {
  await verifyClientCss(clientDirectory);
});

test("/healthz is healthy and uncached", async () => {
  const health = await request("/healthz");
  assert.equal(health.status, 200, "/healthz status");
  assert.equal(health.headers.get("cache-control"), "no-store", "/healthz Cache-Control");
  assert.equal(await health.text(), "ok");
});

test.each([
  ["/", "en"],
  ["/en", "en"],
  ["/zh", "zh"],
])("%s SSR renders the %s document", async (path, locale) => {
  const response = await request(path);
  assert.equal(response.status, 200, `${path} SSR status`);
  assert.match(await response.text(), new RegExp(`<html lang="${locale}"[^>]*>.*<h1[ >]`, "s"));
});

const pkce = `?code_challenge=${"A".repeat(43)}&state=${"B".repeat(43)}`;
test.each(["/sign-in", `/desktop-sign-in${pkce}`, `/mobile-sign-in${pkce}`])(
  "%s is uncached",
  async (path) => {
    const response = await request(path);
    assert.equal(response.status, 200, `${path} status`);
    assert.equal(response.headers.get("cache-control"), "no-store", `${path} Cache-Control`);
    await response.body?.cancel();
  },
);

const mediaType = (header: string | null) => header?.split(";", 1)[0]?.trim();

test("each static asset has its expected content type, nosniff, and an immutable cache header", async () => {
  for (const asset of new Bun.Glob("assets/*").scanSync(clientDirectory)) {
    const response = await request(`/${asset}`);
    assert.equal(response.status, 200, `${asset} status`);
    assert.equal(
      mediaType(response.headers.get("content-type")),
      mediaType(Bun.file(join(clientDirectory, asset)).type),
      `${asset} Content-Type`,
    );
    assert.equal(response.headers.get("x-content-type-options"), "nosniff", `${asset} nosniff`);
    assert.equal(
      response.headers.get("cache-control"),
      "public, max-age=31536000, immutable",
      `${asset} Cache-Control`,
    );
    await response.body?.cancel();
  }
});

test("missing static assets have a 404 status and are uncached", async () => {
  const missing = await request("/assets/verify-missing.js");
  assert.equal(missing.status, 404, "Missing asset status");
  assert.equal(missing.headers.get("cache-control"), "no-store", "Missing asset Cache-Control");
  await missing.body?.cancel();
});
