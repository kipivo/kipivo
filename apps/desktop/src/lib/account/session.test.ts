import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, vi } from "vitest";
import { createAccount } from "./session.js";

const origin = "https://app.example.test";
const codes = {
  user_code: "ABCD2345",
  device_code: "private-example",
  interval: 5,
  expires_in: 600,
  verification_uri_complete: "https://untrusted.example.test/",
};
const user = { name: "Ada", email: "ada@example.test" };
const ownerOf = (id: string) =>
  createHash("sha256")
    .update(JSON.stringify([origin, id]))
    .digest("hex");
const signedIn = { state: "signedIn", user, owner: ownerOf("internal"), temporary: false };
const signedOut = { state: "signedOut" };
const pending = {
  state: "pending",
  code: codes.user_code,
  url: origin + "/device",
  retrying: false,
  retryMs: 5000,
};
const failure = (error: string) => Response.json({ error }, { status: 400 });
const rejects = (code: string) => (error: unknown) => error === code;

function fixture(memoryOnly = false) {
  let time = 0;
  let saved: string | null = null;
  let sequence = 0;
  const opened: string[] = [];
  const requests: string[] = [];
  const store = {
    async load() {
      return saved;
    },
    async save(token: string) {
      saved = token;
      return ++sequence;
    },
    async confirm(id: number) {
      assert.equal(id, sequence);
      return null;
    },
    async delete(token: string) {
      if (saved !== token) return false;
      saved = null;
      return true;
    },
  };
  const handlers: Record<string, (request: Request) => Response | Promise<Response>> = {
    "device/code": () => Response.json(codes),
    "device/token": () => Response.json({ access_token: "example" }),
    "get-session": () =>
      Response.json({ user: { ...user, id: "internal" }, session: { id: "internal" } }),
    "sign-out": () => Response.json({ success: true }),
  };
  const transport: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    const route = new URL(req.url).pathname.slice("/api/auth/".length);
    requests.push(route);
    const handler = handlers[route];
    if (!handler) throw new Error("unexpected endpoint");
    return handler(req);
  };
  const open = async (url: string) => {
    opened.push(url);
  };
  const restart = () =>
    createAccount({ origin, store: memoryOnly ? null : store, open, now: () => time, transport });
  return {
    store,
    requests,
    handlers,
    opened,
    restart,
    account: restart(),
    advance(ms = 5000) {
      time += ms;
    },
  };
}

test("history follows a verified user ID, independent of credentials and profile changes", async () => {
  const { account, handlers, store } = fixture();
  await store.save("first");
  assert.deepEqual(await account.status(), signedIn);
  await store.save("rotated");
  const renamed = { name: "Another name", email: "new@example.test" };
  handlers["get-session"] = () => Response.json({ user: { ...renamed, id: "internal" } });
  assert.deepEqual(await account.status(), { ...signedIn, user: renamed });
  handlers["get-session"] = () => Response.json({ user: { ...user, id: "different" } });
  assert.deepEqual(await account.status(), { ...signedIn, owner: ownerOf("different") });
  await store.save("unverified");
  for (const id of [undefined, " ", 5]) {
    handlers["get-session"] = () => Response.json({ user: { ...user, id } });
    assert.deepEqual(await account.status(), { state: "offline" });
  }
});

test("an offline refresh can only retain the already verified credential's open workspace", async () => {
  const { account, store, handlers, restart } = fixture();
  await store.save("known");
  assert.deepEqual(await account.status(), signedIn);
  handlers["get-session"] = () => Response.json(null, { status: 503 });
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await account.status(), { state: "offline", keepWorkspace: true });
  }
  assert.deepEqual(await restart().status(), { state: "offline" });
  await store.save("unknown");
  assert.deepEqual(await account.status(), { state: "offline" });
  handlers["get-session"] = () => Response.json(null);
  assert.deepEqual(await account.status(), signedOut);
});

test("the code and viewer are public projections and the bearer stays scoped to session requests", async () => {
  const { account, store, requests, handlers, opened, advance, restart } = fixture();
  const calls: string[] = [];
  for (const [route, handler] of Object.entries(handlers)) {
    handlers[route] = async (req) => {
      const bearer = req.headers.get("authorization") === "Bearer example";
      if (
        req.url === origin + "/api/auth/" + route &&
        req.credentials === "omit" &&
        req.redirect === "error" &&
        req.cache === "no-store" &&
        req.method === (route === "get-session" ? "GET" : "POST") &&
        (route.startsWith("device/") ? !req.headers.has("authorization") : bearer)
      ) {
        calls.push(route);
      }
      return handler(req);
    };
  }
  assert.deepEqual(await account.status(), signedOut);
  assert.deepEqual(await account.startSignIn(), pending);
  assert.deepEqual(await account.startSignIn(), pending);
  assert.deepEqual(opened, [origin + "/device?user_code=ABCD2345"]);
  advance(4999);
  assert.deepEqual(await account.status(), { ...pending, retryMs: 1 });
  assert.deepEqual(requests, ["device/code"]);
  advance(1);
  assert.deepEqual(await account.status(), signedIn);
  assert.ok(await store.load());
  assert.deepEqual(account.cancelSignIn(), signedIn);
  const restored = restart();
  assert.deepEqual(await restored.status(), signedIn);
  assert.deepEqual(await restored.signOut(), signedOut);
  assert.ok((await store.load()) === null);
  assert.deepEqual(calls, [
    "device/code",
    "device/token",
    "get-session",
    "get-session",
    "sign-out",
  ]);
  assert.deepEqual(calls, requests);
});

test("a tab without a credential store can verify and revoke only its own in-memory session", async () => {
  const { account, advance, restart, requests } = fixture(true);
  assert.deepEqual(await account.status(), signedOut);
  assert.deepEqual(await account.startSignIn(), pending);
  advance();
  const session = { ...signedIn, temporary: true };
  assert.deepEqual(await account.status(), session);
  assert.deepEqual(await account.status(), session);
  const other = restart();
  assert.deepEqual(await other.status(), signedOut);
  assert.deepEqual(await other.signOut(), signedOut);
  assert.ok(!requests.includes("sign-out"));
  assert.deepEqual(await account.signOut(), signedOut);
  assert.equal(requests.at(-1), "sign-out");
  assert.deepEqual(await account.status(), signedOut);
});

test("malformed codes never reach the opener and a rate limit has a specific error", async () => {
  const { account, handlers, opened } = fixture();
  for (const invalid of [
    { user_code: "ABCD&X=1" },
    { user_code: "ABCD2340" },
    { user_code: "ABCDE2345" },
    { device_code: "" },
    { device_code: 123 },
    { expires_in: 601 },
    { interval: 0 },
    { interval: 1.5 },
    { interval: 6, expires_in: 5 },
  ]) {
    handlers["device/code"] = () => Response.json({ ...codes, ...invalid });
    await assert.rejects(account.startSignIn(), rejects("ACCOUNT_UNAVAILABLE"));
  }
  handlers["device/code"] = () => Response.json({}, { status: 429 });
  await assert.rejects(account.startSignIn(), rejects("ACCOUNT_LIMITED"));
  assert.equal(opened.length, 0);
});

test("slowdown, transport failures, throttling and recovery respect the polling deadline", async () => {
  const { account, advance, handlers, requests } = fixture();
  await account.startSignIn();
  async function retry(handler: () => Response, delay: number, retrying: boolean) {
    const calls = requests.length;
    handlers["device/token"] = handler;
    assert.deepEqual(await account.status(), { ...pending, retrying, retryMs: delay });
    advance(delay - 1);
    assert.deepEqual(await account.status(), { ...pending, retrying, retryMs: 1 });
    assert.equal(requests.length, calls + 1);
    advance(1);
  }
  advance();
  await retry(() => failure("authorization_pending"), 5000, false);
  await retry(() => failure("slow_down"), 10_000, false);
  await retry(
    () => {
      throw new TypeError("offline");
    },
    20_000,
    true,
  );
  await retry(() => new Response("", { status: 503 }), 40_000, true);
  await retry(() => new Response("", { status: 408 }), 60_000, true);
  await retry(
    () =>
      new Response("", {
        status: 429,
        headers: { "x-retry-after": "70", "retry-after": "65" },
      }),
    70_000,
    true,
  );
  await retry(() => failure("authorization_pending"), 10_000, false);
  await retry(
    () =>
      new Response("", {
        status: 429,
        headers: { "retry-after": "3600" },
      }),
    380_000,
    true,
  );
  await assert.rejects(account.status(), rejects("ACCOUNT_EXPIRED"));
  assert.deepEqual(await account.status(), signedOut);
});

test("terminal grant failures discard the attempt", async () => {
  for (const [error, code] of Object.entries({
    invalid_grant: "ACCOUNT_EXPIRED",
    expired_token: "ACCOUNT_EXPIRED",
    access_denied: "ACCOUNT_DENIED",
    other: "ACCOUNT_UNAVAILABLE",
  })) {
    const { account, advance, handlers } = fixture();
    handlers["device/token"] = () => failure(error);
    await account.startSignIn();
    advance();
    await assert.rejects(account.status(), rejects(code));
    assert.deepEqual(await account.status(), signedOut);
  }
});

test("only an explicit null session or an unsupported credential clears a saved session", async () => {
  const { account, store, handlers } = fixture();
  await store.save("example");
  for (const response of [
    new Response(null, { status: 204 }),
    new Response(""),
    new Response("invalid"),
    new Response("null", { headers: { "content-type": "text/plain" } }),
    Response.json(null, { status: 503 }),
    Response.json({ code: "UNAUTHORIZED" }, { status: 401 }),
    Response.json({ user: { id: "x" } }),
    Response.json({ user }),
    Response.json({ user: { ...user, id: " " } }),
  ]) {
    handlers["get-session"] = () => response;
    assert.deepEqual(await account.status(), { state: "offline" });
    assert.ok(await store.load());
  }
  handlers["get-session"] = () => Response.json(null);
  assert.deepEqual(await account.status(), signedOut);
  assert.ok((await store.load()) === null);
  await store.save("legacy");
  handlers["get-session"] = () =>
    Response.json({ code: "INVALID_DESKTOP_SESSION" }, { status: 401 });
  assert.deepEqual(await account.status(), signedOut);
  assert.ok((await store.load()) === null);
});

test("a locked store or rejected write allows temporary sign-in and preserves other credentials", async () => {
  for (const locked of [true, false]) {
    const { account, advance, store } = fixture();
    const original = { ...store };
    if (locked) {
      await store.save("unreadable");
      store.load = async () => {
        throw "ACCOUNT_STORAGE";
      };
      await assert.rejects(account.status(), rejects("ACCOUNT_STORAGE"));
    } else {
      store.save = async () => {
        throw "ACCOUNT_STORAGE";
      };
    }
    await account.startSignIn();
    advance();
    const session = { ...signedIn, temporary: true };
    assert.deepEqual(await account.status(), session);
    assert.deepEqual(account.cancelSignIn(), session);
    assert.deepEqual(await account.status(), session);
    assert.deepEqual(await account.signOut(), signedOut);
    assert.ok((await original.load()) === (locked ? "unreadable" : null));
  }
});

test("deletion failure keeps the current account and a failed revoke reports local-only sign-out", async () => {
  const { account, store, handlers, requests } = fixture();
  await store.save("example");
  assert.deepEqual(await account.status(), signedIn);
  const remove = store.delete;
  store.delete = async () => {
    throw "ACCOUNT_STORAGE";
  };
  await assert.rejects(account.signOut(), rejects("ACCOUNT_STORAGE"));
  assert.deepEqual(account.cancelSignIn(), signedIn);
  assert.ok(await store.load());
  assert.ok(!requests.includes("sign-out"));
  store.delete = remove;
  handlers["sign-out"] = () => Response.json({ success: false });
  await assert.rejects(account.signOut(), rejects("ACCOUNT_LOCAL_ONLY"));
  assert.ok((await store.load()) === null);
  assert.deepEqual(await account.status(), signedOut);
});

test("sign-out refreshes a replaced credential without deleting or revoking the other account", async () => {
  const { account, store, handlers, requests } = fixture();
  await store.save("first");
  assert.deepEqual(await account.status(), signedIn);
  await store.save("second");
  const replacement = { name: "Grace", email: "grace@example.test" };
  handlers["get-session"] = () => Response.json({ user: { ...replacement, id: "other" } });
  assert.deepEqual(await account.signOut(), {
    ...signedIn,
    user: replacement,
    owner: ownerOf("other"),
  });
  assert.ok((await store.load()) === "second");
  assert.ok(!requests.includes("sign-out"));
});

test("sign-out during a refresh stays bound to the displayed account", async () => {
  const { account, store, handlers, requests } = fixture();
  await store.save("first");
  assert.deepEqual(await account.status(), signedIn);
  await store.save("second");
  const verifying = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  handlers["get-session"] = () => {
    verifying.resolve();
    return response.promise;
  };
  const refresh = account.status();
  await verifying.promise;
  const leaving = account.signOut();
  const replacement = { name: "Grace", email: "grace@example.test" };
  handlers["get-session"] = () => Response.json({ user: { ...replacement, id: "other" } });
  response.resolve(Response.json({ user: { ...replacement, id: "other" } }));
  await refresh;
  assert.deepEqual(await leaving, { ...signedIn, user: replacement, owner: ownerOf("other") });
  assert.ok((await store.load()) === "second");
  assert.ok(!requests.includes("sign-out"));
});

test("a replacement that cannot be read still invalidates the displayed account", async () => {
  const { account, store, requests } = fixture();
  await store.save("first");
  assert.deepEqual(await account.status(), signedIn);
  await store.save("second");
  store.load = async () => {
    throw "ACCOUNT_STORAGE";
  };
  await assert.rejects(account.signOut(), rejects("ACCOUNT_CHANGED"));
  assert.deepEqual(account.cancelSignIn(), signedOut);
  assert.ok(!requests.includes("sign-out"));
});

test("an invalidated session is signed out even if the credential cannot be removed", async () => {
  const { account, store, handlers, advance } = fixture();
  await store.save("expired");
  assert.deepEqual(await account.status(), signedIn);
  store.delete = async () => {
    throw "ACCOUNT_STORAGE";
  };
  handlers["get-session"] = () => Response.json(null);
  await assert.rejects(account.status(), rejects("ACCOUNT_CLEANUP"));
  assert.deepEqual(account.cancelSignIn(), signedOut);
  assert.deepEqual(await account.startSignIn(), pending);
  advance();
  handlers["get-session"] = () => Response.json({ user: { ...user, id: "internal" } });
  assert.deepEqual(await account.status(), { ...signedIn, temporary: true });
  assert.ok((await store.load()) === "expired");
});

test("older WebViews can start, cancel, restore and revoke without AbortSignal helpers", async () => {
  const { account, advance, handlers, restart } = fixture();
  const descriptors = [
    [AbortSignal, "any"],
    [AbortSignal, "timeout"],
    [AbortSignal.prototype, "throwIfAborted"],
  ] as const;
  const restore = descriptors.map(([target, key]) => {
    const descriptor = Object.getOwnPropertyDescriptor(target, key)!;
    Reflect.deleteProperty(target, key);
    return () => Object.defineProperty(target, key, descriptor);
  });
  try {
    assert.deepEqual(await account.startSignIn(), pending);
    advance();
    assert.deepEqual(await account.status(), signedIn);
    const restored = restart();
    assert.deepEqual(await restored.status(), signedIn);
    assert.deepEqual(await restored.signOut(), signedOut);
    const started = Promise.withResolvers<void>();
    handlers["device/code"] = (request) =>
      new Promise((_, reject) => {
        request.signal.addEventListener("abort", () => reject(new Error("cancelled")));
        started.resolve();
      });
    const opening = restored.startSignIn();
    await started.promise;
    restored.cancelSignIn();
    assert.deepEqual(await opening, signedOut);
  } finally {
    for (const reset of restore) reset();
  }
});

test("Escape interrupts issuance and queued attempts without opening a browser", async () => {
  const { account, handlers, opened, requests } = fixture();
  const started = Promise.withResolvers<void>();
  handlers["device/code"] = (request) =>
    new Promise((_, reject) => {
      request.signal.addEventListener("abort", () => reject(request.signal.reason));
      started.resolve();
    });
  const first = account.startSignIn();
  const second = account.startSignIn();
  await started.promise;
  assert.deepEqual(account.cancelSignIn(), signedOut);
  assert.deepEqual(await Promise.all([first, second]), [signedOut, signedOut]);
  assert.deepEqual(opened, []);
  assert.deepEqual(requests, ["device/code"]);
});

test("a stalled request is aborted after ten seconds even without user cancellation", async ({
  onTestFinished,
}) => {
  const { account, handlers, opened } = fixture();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const started = Promise.withResolvers<AbortSignal>();
  handlers["device/code"] = (request) =>
    new Promise((_, reject) => {
      request.signal.addEventListener("abort", () => reject(new Error("timed out")));
      started.resolve(request.signal);
    });
  const opening = account.startSignIn();
  const signal = await started.promise;
  vi.advanceTimersByTime(9999);
  assert.ok(!signal.aborted);
  vi.advanceTimersByTime(1);
  assert.ok(signal.aborted);
  await assert.rejects(opening, rejects("ACCOUNT_UNAVAILABLE"));
  assert.deepEqual(opened, []);
});

test("cancellation skips a blocked keyring read and leaves the saved session untouched", async () => {
  const { account, store, opened, requests } = fixture();
  await store.save("example");
  assert.deepEqual(await account.status(), signedIn);
  const read = store.load;
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<string>();
  store.load = () => {
    started.resolve();
    return gate.promise;
  };
  const checking = account.startSignIn();
  await started.promise;
  assert.deepEqual(account.cancelSignIn(), signedIn);
  gate.resolve("example");
  assert.deepEqual(await checking, signedIn);
  assert.ok(await read());
  assert.deepEqual(opened, []);
  assert.deepEqual(requests, ["get-session"]);
});

test("sign-out cannot be undone by a pending restore", async () => {
  const { account, handlers, store } = fixture();
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  handlers["get-session"] = () => {
    started.resolve();
    return response.promise;
  };
  await store.save("example");
  const checking = account.status();
  await started.promise;
  const done = account.signOut();
  response.resolve(Response.json({ user: { ...user, id: "internal" } }));
  assert.deepEqual(await checking, signedOut);
  assert.deepEqual(await done, signedOut);
  assert.ok((await store.load()) === null);
});

test("concurrent polls share a single exchange and cannot take over a reissued code", async () => {
  const { account, advance, handlers, requests, store } = fixture();
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  handlers["device/token"] = () => {
    started.resolve();
    return response.promise;
  };
  await account.startSignIn();
  advance();
  const polls = [account.status(), account.status()];
  await started.promise;
  assert.deepEqual(account.cancelSignIn(), signedOut);
  assert.deepEqual(await account.startSignIn(), pending);
  response.resolve(Response.json({ access_token: "superseded" }));
  assert.deepEqual(await Promise.all(polls), [signedOut, signedOut]);
  assert.ok((await store.load()) === null);
  assert.deepEqual(requests, ["device/code", "device/token", "device/code", "sign-out"]);
  assert.deepEqual(await account.status(), pending);
  handlers["device/token"] = () => Response.json({ access_token: "replacement" });
  advance();
  assert.deepEqual(await account.status(), signedIn);
  assert.ok((await store.load()) === "replacement");
});

test("a stale save receipt cannot authorize a grant or erase a replacement", async () => {
  const { account, store, advance, requests } = fixture();
  store.confirm = async () => {
    await store.save("replacement");
    throw "ACCOUNT_STORAGE";
  };
  await account.startSignIn();
  advance();
  await assert.rejects(account.status(), rejects("ACCOUNT_STORAGE"));
  assert.deepEqual(account.cancelSignIn(), signedOut);
  assert.ok((await store.load()) === "replacement");
  assert.equal(requests.filter((request) => request === "sign-out").length, 1);
});

test("final confirmation closes cancellation before dispatch and survives the code deadline", async () => {
  const { account, store, advance, restart, requests } = fixture();
  const started = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<null>();
  let confirming = false;
  store.confirm = async () => {
    assert.ok(confirming);
    started.resolve();
    return reply.promise;
  };
  await account.startSignIn();
  advance();
  const checking = account.status(() => {
    confirming = true;
  });
  await started.promise;
  const lateCancel = account.cancelSignIn();
  advance(600_000);
  const concurrent = account.status();
  reply.resolve(null);
  for (const status of [checking, lateCancel, concurrent, restart().status()]) {
    assert.deepEqual(await status, signedIn);
  }
  assert.ok(!requests.includes("sign-out"));
});

test("an explicit sign-out during confirmation revokes the committed session", async () => {
  const { account, store, advance, restart, requests } = fixture();
  const started = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<null>();
  store.confirm = async () => {
    started.resolve();
    return reply.promise;
  };
  await account.startSignIn();
  advance();
  const checking = account.status();
  await started.promise;
  const signOut = account.signOut();
  reply.resolve(null);
  assert.deepEqual(await checking, signedIn);
  assert.deepEqual(await signOut, signedOut);
  assert.deepEqual(await restart().status(), signedOut);
  assert.equal(requests.filter((name) => name === "sign-out").length, 1);
});

test("cancellation queues cleanup before the write receipt arrives and retries a failed delete", async () => {
  const { account, store, advance, requests } = fixture();
  const saved = Promise.withResolvers<void>();
  const receipt = Promise.withResolvers<number>();
  const initial = { ...store };
  let removals = 0;
  let confirmations = 0;
  store.save = async (token) => {
    await initial.save(token);
    saved.resolve();
    return receipt.promise;
  };
  store.confirm = async () => {
    confirmations++;
    return null;
  };
  store.delete = async (token) => {
    if (++removals === 1) throw "ACCOUNT_STORAGE";
    return initial.delete(token);
  };
  await account.startSignIn();
  advance();
  const result = account.status();
  await saved.promise;
  assert.deepEqual(account.cancelSignIn(), signedOut);
  assert.equal(removals, 1);
  receipt.resolve(1);
  assert.deepEqual(await result, signedOut);
  assert.equal(removals, 2);
  assert.equal(confirmations, 0);
  assert.ok((await store.load()) === null);
  assert.equal(requests.filter((request) => request === "sign-out").length, 1);
});

for (const expire of [true, false]) {
  test(`${expire ? "expiry" : "cancellation"} during a blocked save rolls back and revokes the grant`, async () => {
    const { account, advance, requests, store } = fixture();
    const saving = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const save = store.save;
    store.save = async (token) => {
      saving.resolve();
      await gate.promise;
      return save(token);
    };
    await account.startSignIn();
    advance();
    const installing = account.status();
    await saving.promise;
    if (expire) advance(600_000);
    else assert.deepEqual(account.cancelSignIn(), signedOut);
    gate.resolve();
    if (expire) await assert.rejects(installing, rejects("ACCOUNT_EXPIRED"));
    else assert.deepEqual(await installing, signedOut);
    assert.ok((await store.load()) === null);
    assert.equal(requests.at(-1), "sign-out");
  });
}
