import assert from "node:assert/strict";
import { test } from "vitest";
import { serviceAddress, serviceListener } from "./services.js";

test("the local URL controls both the client origin and the listener", () => {
  for (const [name, key, scheme, port] of [
    ["web", "APP_URL", "http", 3100],
    ["api", "API_URL", "http", 3101],
    ["relay", "RELAY_URL", "ws", 3102],
  ] as const) {
    assert.equal(serviceAddress(name, {}).origin, `${scheme}://127.0.0.1:${port}`);
    const env = { [key]: `${scheme}://127.0.0.1:${port + 1000}/` };
    assert.equal(serviceAddress(name, env).origin, env[key]?.slice(0, -1));
    assert.deepEqual(serviceListener(name, env), { host: "127.0.0.1", port: port + 1000 });
    assert.equal(serviceListener(name, { ...env, PORT: "8080" }).port, 8080);
  }
  assert.deepEqual(serviceListener("api", { API_URL: "http://[::1]:4321" }), {
    host: "::1",
    port: 4321,
  });
  assert.equal(serviceAddress("web", { APP_URL: "http://localhost:80" }).port, 80);
});

test("public and private network origins never choose a local bind interface or port", () => {
  const env = {
    APP_URL: "https://app.example.com:8443",
    API_URL: "http://api.railway.internal:9090",
    RELAY_URL: "wss://relay.example.com",
  };
  assert.deepEqual(serviceListener("web", env), { host: "127.0.0.1", port: 3100 });
  assert.equal(serviceListener("api", env).port, 3101);
  assert.equal(serviceListener("relay", env).port, 3102);
  assert.deepEqual(
    serviceListener("api", { ...env, HOST: "::", PORT: "7001", NITRO_PORT: "7002" }),
    {
      host: "::",
      port: 7001,
    },
  );
  assert.equal(serviceListener("web", { ...env, NITRO_PORT: "7700" }).port, 7700);
  assert.equal(
    serviceListener("web", { BETTER_AUTH_URL: env.APP_URL, WEB_PORT: "7400" }).port,
    7400,
  );
  assert.equal(
    serviceListener("api", { API_UPSTREAM_URL: env.API_URL, API_PORT: "7401" }).port,
    7401,
  );
  assert.equal(serviceListener("relay", { ...env, RELAY_PORT: "7402", PORT: "8080" }).port, 8080);
});

test("old checkouts can migrate without silently redirecting login or proxy requests", () => {
  assert.equal(serviceAddress("web", { WEB_PORT: "4071" }).origin, "http://127.0.0.1:4071");
  assert.equal(serviceAddress("api", { API_PORT: "4072" }).origin, "http://127.0.0.1:4072");
  assert.equal(serviceAddress("relay", { RELAY_PORT: "4073" }).port, 4073);
  assert.equal(serviceAddress("api", { API_UPSTREAM_URL: "http://localhost:4074" }).port, 4074);
  assert.equal(
    serviceAddress("web", { APP_URL: "http://127.0.0.1:4040", WEB_PORT: "3100" }).port,
    4040,
  );
  const web = { APP_URL: "https://example.test", BETTER_AUTH_URL: "https://EXAMPLE.test:443/" };
  assert.equal(serviceAddress("web", web).origin, web.APP_URL);
  assert.throws(
    () => serviceAddress("web", { ...web, APP_URL: "https://other.test" }),
    /APP_URL.*BETTER_AUTH_URL/,
  );
  assert.throws(
    () =>
      serviceAddress("api", {
        API_URL: "https://one.test",
        API_UPSTREAM_URL: "https://two.test",
      }),
    /API_URL.*API_UPSTREAM_URL/,
  );
});

test("reject invalid addresses and ports without disclosing their values", () => {
  for (const [service, key, scheme] of [
    ["web", "APP_URL", "http"],
    ["api", "API_URL", "http"],
    ["relay", "RELAY_URL", "ws"],
  ] as const) {
    for (const text of [
      "ftp://127.0.0.1",
      `${scheme}://private@127.0.0.1`,
      `${scheme}://127.0.0.1:0`,
      `${scheme}://127.0.0.1:`,
      `${scheme}://127.0.0.1:65536`,
      `${scheme}://127.1`,
      `${scheme}://0x7f000001`,
      `${scheme}://%31%32%37.0.0.1`,
      `${scheme}://127.0.0.1/private`,
      `${scheme}://127.0.0.1/private/..`,
      `${scheme}://127.0.0.1?private`,
      `${scheme}://127.0.0.1#private`,
      `${scheme}://127.0.0.1\n`,
    ]) {
      assert.throws(
        () => serviceAddress(service, { [key]: text }),
        (error) =>
          error instanceof Error &&
          error.message.includes(key) &&
          !error.message.includes("private"),
      );
    }
    for (const port of ["0", "65536", "1e2", "5.1", "3000abc", ""]) {
      assert.throws(() => serviceListener(service, { PORT: port }), /port/i);
    }
  }
  assert.throws(() => serviceAddress("web", { APP_URL: "http://example.test" }), /APP_URL/);
  assert.throws(() => serviceAddress("relay", { RELAY_URL: "ws://example.test" }), /RELAY_URL/);
});
