import { afterAll, beforeAll, test } from "bun:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { verifyClientCss } from "../../../scripts/verify-client-css";

const webDirectory = join(import.meta.dir, "..");
const clientDirectory = join(webDirectory, ".output/public");
let origin: URL;
let server: Bun.Subprocess | undefined;
let api: ReturnType<typeof Bun.serve> | undefined;
const sessionChecks: Array<string | null> = [];
const workspaceChecks: Array<string | null> = [];
const fixtureCookie = "better-auth.session_token=fixture-session";
const emptyCookie = "__Secure-better-auth.session_token=fixture-empty";
const unavailableCookie = "better-auth.session_token=fixture-unavailable";
const fixtureWorkspace = {
  id: "01942f01-0000-7000-8000-000000000001",
  name: "SSR workspace fixture",
  isPersonal: true,
};
const fixtureTeamWorkspace = {
  id: "01942f01-0000-7000-8000-000000000002",
  name: "SSR team fixture",
  isPersonal: false,
};

function request(path: string, headers?: HeadersInit) {
  return fetch(new URL(path, origin), {
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(2000),
  });
}

beforeAll(async () => {
  const listener = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  origin = listener.url;
  const port = String(listener.port);
  await listener.stop(true);

  api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      const cookie = req.headers.get("cookie");
      if (path === "/api/auth/get-session") {
        sessionChecks.push(cookie);
        const signedIn = [fixtureCookie, emptyCookie, unavailableCookie].some(
          (item) => item === cookie,
        );
        return Response.json(signedIn ? { user: { id: "fixture-user" } } : null);
      }
      if (path === "/rpc/workspaces/list") {
        workspaceChecks.push(cookie);
        if (cookie === fixtureCookie)
          return Response.json({ json: [fixtureTeamWorkspace, fixtureWorkspace] });
        if (cookie === emptyCookie) return Response.json({ json: [] });
        return new Response(null, { status: 503 });
      }
      return new Response(null, { status: 404 });
    },
  });
  server = Bun.spawn(
    [process.execPath, "--max-http-header-size=327680", "./.output/server/index.mjs"],
    {
      cwd: webDirectory,
      env: {
        NODE_ENV: "production",
        HOST: "127.0.0.1",
        PORT: port,
        KIPIVO_WEB_API_TARGET: api.url.origin,
        KIPIVO_PUBLIC_URL: "https://public.example.test",
        KIPIVO_ANDROID_APK_URL: "https://downloads.example.test/kipivo.apk",
      },
      stdout: "inherit",
      stderr: "inherit",
    },
  );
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
  await api?.stop(true);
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

const authPages = [
  ["/sign-in", "Sign in to the console"],
  ["/sign-up", "Create account"],
  ["/forgot-password", "Reset password"],
  ["/reset-password?token=fixture", "Reset password"],
  ["/two-factor", "Verify your sign-in"],
  [`/desktop-sign-in${pkce}`, "Sign in to the console"],
  [`/mobile-sign-in${pkce}`, "Sign in to the console"],
  ["/oauth/consent", "Authorize application"],
] as const;

test.each(authPages)(
  "%s renders an uncached auth page with referrer protection",
  async (path, heading) => {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    const html = await response.text();
    assert.match(html, new RegExp(`<h1[^>]*>${heading}`));
    assert.match(html, /<meta name="referrer" content="no-referrer"/);
    assert.doesNotMatch(html, /<meta name="referrer" content="same-origin"/);
  },
);

test.each(["/auth", "/auth/sign-in", "/auth/sign-up", "/auth/two-factor"])(
  "%s does not expose a prefixed auth route",
  async (path) => {
    const response = await request(path);
    assert.equal(response.status, 404);
    await response.body?.cancel();
  },
);

test("signed-out home links to dedicated auth pages without an inline sign-in form", async () => {
  const response = await request("/");
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<header[^>]*>.*href="\/sign-in"[^>]*>Sign in.*<\/header>/s);
  const closing = html.match(/<section aria-labelledby="closing-cta"[\s\S]*?<\/section>/)?.[0];
  assert.ok(closing);
  assert.match(closing, /href="\/sign-in"/);
  assert.match(closing, /href="\/sign-up"/);
  assert.doesNotMatch(
    html,
    /<form[ >]|name="(?:email|password|username)"|Sign in to the console|Dev Login/,
  );
});

test("public documents do not preload the console or the client transport", async () => {
  const markers = ["Missing ConsoleProvider", "X-Kipivo-Filename"];
  const assets = await Promise.all(
    Array.from(new Bun.Glob("assets/*.js").scanSync(clientDirectory), async (path) => ({
      path: `/${path}`,
      source: await Bun.file(join(clientDirectory, path)).text(),
    })),
  );
  const sourceByPath = new Map(assets.map(({ path, source }) => [path, source]));
  for (const marker of markers) {
    assert.ok(
      assets.some(({ source }) => source.includes(marker)),
      `Expected build marker ${marker}`,
    );
  }

  const transpiler = new Bun.Transpiler({ loader: "js" });
  for (const path of [
    "/",
    "/en",
    "/zh/privacy",
    ...authPages.map(([path]) => path),
    "/invitations/fixture",
  ]) {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    const html = await response.text();
    const pending = Array.from(
      html.matchAll(/(?:href|src)="(\/assets\/[^"]+\.js)"/g),
      ([, asset]) => asset!,
    );
    assert.ok(pending.length, `No client entry assets found for ${path}`);
    const visited = new Set<string>();
    while (pending.length) {
      const asset = pending.pop()!;
      if (visited.has(asset)) continue;
      visited.add(asset);
      const source = sourceByPath.get(asset);
      assert.ok(source, `Missing client asset ${asset} from ${path}`);
      for (const marker of markers) {
        assert.ok(!source.includes(marker), `${path} loads ${marker} in ${asset}`);
      }
      for (const imported of transpiler.scanImports(source)) {
        if (imported.kind !== "import-statement") continue;
        const importedPath = new URL(imported.path, new URL(asset, origin)).pathname;
        if (sourceByPath.has(importedPath)) pending.push(importedPath);
      }
    }
  }
}, 15_000);

test.each([
  "/console",
  "/sign-in",
  `/desktop-sign-in${pkce}`,
  `/mobile-sign-in${pkce}`,
  "/forgot-password",
  "/reset-password?token=fixture",
])("%s is uncached", async (path) => {
  const response = await request(path);
  assert.equal(response.status, 200, `${path} status`);
  assert.equal(response.headers.get("cache-control"), "no-store", `${path} Cache-Control`);
  await response.body?.cancel();
});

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

test.each([
  ["/en/privacy", "en", "privacy"],
  ["/zh/terms", "zh", "terms"],
  ["/en", "en", ""],
  ["/zh", "zh", ""],
])("%s has localized, cacheable metadata", async (path, locale, page) => {
  const response = await request(path);
  assert.equal(response.status, 200);
  assert.equal(
    response.headers.get("cache-control"),
    "public, max-age=300, stale-while-revalidate=86400",
  );
  assert.equal(response.headers.get("vary")?.includes("Cookie"), undefined);
  const html = await response.text();
  const suffix = page ? `/${page}` : "";
  assert.ok(html.includes(`<html lang="${locale}"`));
  assert.equal(html.includes('href="https://downloads.example.test/kipivo.apk"'), page === "");
  assert.ok(html.includes(`<link rel="canonical" href="https://public.example.test${path}"`));
  assert.ok(html.includes(`hrefLang="en" href="https://public.example.test/en${suffix}"`));
  assert.ok(html.includes(`hrefLang="zh" href="https://public.example.test/zh${suffix}"`));
  assert.ok(html.includes(`hrefLang="x-default" href="https://public.example.test/en${suffix}"`));
  assert.ok(html.includes('property="og:title"'));
  assert.ok(html.includes('property="og:description"'));
  assert.ok(html.includes('property="og:image" content="https://public.example.test/social.png"'));
});

test("robots and sitemap use the configured origin and include only localized public pages", async () => {
  const robots = await request("/robots.txt");
  assert.equal(robots.status, 200);
  assert.match(robots.headers.get("content-type") ?? "", /^text\/plain/);
  const instructions = await robots.text();
  for (const path of [
    "/console/",
    "/workspaces/",
    "/sign-in",
    "/sign-up",
    "/two-factor",
    "/oauth/consent",
    "/desktop-sign-in",
    "/mobile-sign-in",
    "/forgot-password",
    "/reset-password",
    "/api/",
  ])
    assert.ok(instructions.includes(`Disallow: ${path}\n`));
  assert.ok(instructions.includes("Sitemap: https://public.example.test/sitemap.xml"));
  const sitemap = await request("/sitemap.xml");
  assert.equal(sitemap.status, 200);
  assert.match(sitemap.headers.get("content-type") ?? "", /^application\/xml/);
  const xml = await sitemap.text();
  assert.equal(xml.match(/<loc>/g)?.length, 6);
  for (const lang of ["en", "zh"])
    for (const page of ["", "/privacy", "/terms"])
      assert.ok(xml.includes(`<loc>https://public.example.test/${lang}${page}</loc>`));
});

test("signed-in console redirects directly to the default workspace in the initial private response", async () => {
  const headers = { cookie: `${fixtureCookie}; unrelated=cookie; kipivo_locale=en` };
  const sessionsBefore = sessionChecks.length;
  const workspacesBefore = workspaceChecks.length;
  const consolePage = await request("/console", headers);
  assert.equal(consolePage.status, 307);
  assert.equal(consolePage.headers.get("cache-control"), "no-store");
  assert.equal(
    new URL(consolePage.headers.get("location")!, origin).pathname,
    `/console/workspaces/${fixtureWorkspace.id}`,
  );
  const body = await consolePage.text();
  assert.doesNotMatch(body, /fixture-session|unrelated=cookie/);
  assert.deepEqual(sessionChecks.slice(sessionsBefore), [fixtureCookie]);
  assert.deepEqual(workspaceChecks.slice(workspacesBefore), [fixtureCookie]);

  for (const path of ["/", "/zh/privacy"]) {
    const page = await request(path, path === "/" ? undefined : headers);
    assert.equal(page.status, 200);
    assert.doesNotMatch(await page.text(), /SSR workspace fixture|Loading workspaces?/);
  }
  assert.deepEqual(sessionChecks.slice(sessionsBefore), [fixtureCookie]);
  assert.deepEqual(workspaceChecks.slice(workspacesBefore), [fixtureCookie]);
});

test("signed-in console renders the empty workspace state for a second session", async () => {
  const response = await request("/console", { cookie: emptyCookie });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /No workspaces are available for this account/);
  assert.doesNotMatch(html, /SSR workspace fixture|Loading workspaces?|fixture-empty/);
});

test("failed workspace prefetch keeps the workspace list available for browser retry", async () => {
  const response = await request("/console", { cookie: unavailableCookie });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<h1[^>]*>Workspaces<\/h1>/);
  assert.match(html, /Loading workspaces…/);
  assert.doesNotMatch(html, /SSR workspace fixture|fixture-unavailable/);
});

test("password reset documents with a token suppress referrers", async () => {
  const response = await request("/reset-password?token=fixture");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  const document = await response.text();
  assert.match(document, /<meta name="referrer" content="no-referrer"/);
  assert.doesNotMatch(document, /<meta name="referrer" content="same-origin"/);
});

test("public home serves signed-in visitors without redirecting or fetching workspace data", async () => {
  const before = workspaceChecks.length;
  const response = await request("/", { cookie: fixtureCookie });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(workspaceChecks.length, before);
  const html = await response.text();
  assert.match(html, /<header[^>]*>.*href="\/console"[^>]*>Open console.*<\/header>/s);
  const closing = html.match(/<section aria-labelledby="closing-cta"[\s\S]*?<\/section>/)?.[0];
  assert.ok(closing);
  assert.match(closing, /Signed in and ready to resume/);
  assert.match(closing, /href="\/console"[^>]*>Open console/);
  assert.doesNotMatch(closing, /href="\/sign-(?:up|in)"/);
  assert.doesNotMatch(html, /Sign in to the console/);
});

test.each([
  `/workspaces/${fixtureWorkspace.id}`,
  `/workspaces/${fixtureWorkspace.id}/projects/preview/runs/123?source=bookmark&filter=open`,
])("legacy route %s redirects to its canonical console URL", async (path) => {
  const response = await request(path);
  assert.equal(response.status, 308);
  assert.equal(
    new URL(response.headers.get("location")!, origin).href,
    new URL(`/console${path}`, origin).href,
  );
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test.each([
  ["ASCII", "x".repeat(32_001)],
  ["percent-encoded Unicode", "测".repeat(32_001)],
])(
  "production Prompt Links display an invalid-link notice for oversized %s text",
  async (_, text) => {
    const before = sessionChecks.length;
    const search = new URLSearchParams({ project: fixtureWorkspace.id, text });
    const page = await request(`/dispatch?${search}`, { cookie: "kipivo_locale=en" });
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("cache-control"), "no-store");
    assert.match(
      await page.text(),
      /This dispatch link is invalid or too long\. Ask for a new link\./,
    );
    assert.equal(sessionChecks.length, before);
  },
);

test("production Prompt Links still redirect valid parameters to draft prefill", async () => {
  const search = new URLSearchParams({ project: fixtureWorkspace.id, text: "Only a draft" });
  const page = await request(`/dispatch?${search}`);
  assert.equal(page.status, 307);
  const location = new URL(page.headers.get("location")!, origin);
  assert.equal(location.pathname, "/console/dispatch");
  assert.equal(location.searchParams.get("project"), fixtureWorkspace.id);
  assert.equal(location.searchParams.get("text"), "Only a draft");
});

test("production short links keep only the reference and suppress caching and referrers", async () => {
  const ref = "f".repeat(43);
  const publicPage = await request(`/dispatch?ref=${ref}`);
  assert.equal(publicPage.status, 307);
  assert.equal(publicPage.headers.get("cache-control"), "no-store");
  assert.equal(publicPage.headers.get("referrer-policy"), "no-referrer");
  const location = new URL(publicPage.headers.get("location")!, origin);
  assert.equal(location.pathname + location.search, `/console/dispatch?ref=${ref}`);
  const signIn = await request(location.pathname + location.search);
  assert.equal(signIn.status, 200);
  assert.equal(signIn.headers.get("cache-control"), "no-store");
  assert.equal(signIn.headers.get("referrer-policy"), "no-referrer");
});

test("the unlocalized guide redirects visitors to the standalone docs site in their locale", async () => {
  const response = await request("/docs", { cookie: "kipivo_locale=zh" });
  assert.equal(response.status, 307);
  assert.equal(response.headers.get("location"), "https://docs.kipivo.com/zh");
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test.each([
  ["/en/docs", "https://docs.kipivo.com/en"],
  ["/zh/docs", "https://docs.kipivo.com/zh"],
])("localized guide route %s permanently redirects to %s", async (path, target) => {
  const response = await request(path);
  assert.equal(response.status, 308);
  assert.equal(response.headers.get("location"), target);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("unsupported locale docs route returns 404", async () => {
  const response = await request("/fr/docs");
  assert.equal(response.status, 404);
  await response.body?.cancel();
});
