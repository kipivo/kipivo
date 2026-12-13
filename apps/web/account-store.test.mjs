import test from "node:test";
import assert from "node:assert/strict";
import { createAccountStore } from "./src/stores/account-store.ts";
import { createAuthFlowStore } from "./src/stores/auth-flow-store.ts";

test("header, sign-in form and devices share one session read per root", async () => {
  let requests = 0;
  const client = {
    getSession: async () => ({ user: { id: String(++requests) } }),
    listDevices: async () => [{ id: "d1" }],
  };
  const a = createAccountStore(client);
  const b = createAccountStore(client);
  const header = a.refresh();
  const unwatch = a.watchDevices();
  assert.equal(a.refresh(), header);
  await header;
  assert.equal(requests, 1);
  assert.equal(a.store.getState().devices[0].id, "d1");
  assert.equal(b.store.getState().session, null);
  await b.refresh();
  assert.equal(b.store.getState().session.user.id, "2");
  assert.deepEqual(b.store.getState().devices, []);
  unwatch();
  assert.deepEqual(a.store.getState().devices, []);
});

test("an old response cannot restore a logged-out session or replace another account", async () => {
  const old = Promise.withResolvers();
  let user = "first";
  const account = createAccountStore({
    getSession: () => (user === "first" ? old.promise : Promise.resolve({ user: { id: user } })),
  });
  const previous = account.refresh();
  account.clear();
  user = "second";
  await account.refresh();
  old.resolve({ user: { id: "first" } });
  await previous;
  assert.equal(account.store.getState().session.user.id, "second");
});

test("sign-out discards late device results", async () => {
  const list = Promise.withResolvers();
  const account = createAccountStore({
    getSession: async () => ({ user: { id: "a" } }),
    listDevices: () => list.promise,
  });
  const stop = account.watchDevices();
  const load = account.refresh();
  await Promise.resolve();
  assert.equal(account.store.getState().session.user.id, "a");
  account.clear();
  list.resolve([{ id: "old" }]);
  await load;
  assert.equal(account.store.getState().session, null);
  assert.deepEqual(account.store.getState().devices, []);
  stop();
});

test("revoking a device reloads only the current account and reports failures", async () => {
  let devices = [{ id: "dev" }];
  const account = createAccountStore({
    getSession: async () => ({ user: { id: "u" } }),
    listDevices: async () => devices,
    revokeDevice: async (id) => {
      if (id !== "dev") throw new Error();
      devices = [];
    },
  });
  const stop = account.watchDevices();
  await account.refresh();
  await account.revoke("invalid");
  assert.equal(account.store.getState().error, "devices.revokeError");
  await account.revoke("dev");
  assert.equal(account.store.getState().error, null);
  assert.deepEqual(account.store.getState().devices, []);
  stop();
});

test("sign-in and registration forms isolate auth attempts and reset magic-link state", () => {
  const login = createAuthFlowStore("signin");
  const registration = createAuthFlowStore("signup");
  login.verifyMagic("demo@example.test", true);
  login.setError("common.authErrors.invalidLink");
  login.changeMethod("signin");
  const state = login.store.getState();
  assert.equal(state.preview, false);
  assert.equal(state.magicPendingEmail, null);
  assert.equal(state.error, null);
  login.provider("github");
  assert.equal(registration.store.getState().method, "signup");
  assert.equal(registration.store.getState().activeProvider, null);
  login.finish();
  assert.equal(login.store.getState().activeProvider, null);
});

test("devices mounting while the header publishes a session still load exactly once", async () => {
  let sessions = 0,
    lists = 0,
    stop;
  const account = createAccountStore({
    getSession: async () => {
      sessions++;
      return { user: { id: "u" } };
    },
    listDevices: async () => {
      lists++;
      return [{ id: "current" }];
    },
  });
  const unsubscribe = account.store.subscribe((state) => {
    if (!state.session) return;
    unsubscribe();
    stop = account.watchDevices();
  });
  await account.refresh();
  assert.equal(sessions, 1);
  assert.equal(lists, 1);
  assert.equal(account.store.getState().devices[0].id, "current");
  stop();
});

for (const fail of [false, true]) {
  test("device revocation survives a concurrent refresh, failure=" + fail, async () => {
    const hold = Promise.withResolvers();
    let revoked = false,
      calls = 0;
    const account = createAccountStore({
      getSession: async () => ({ user: { id: "u" } }),
      listDevices: async () => (revoked ? [] : [{ deviceId: "d" }]),
      revokeDevice: async () => {
        calls++;
        await hold.promise;
        if (fail) throw Error("offline");
        revoked = true;
      },
    });
    const stop = account.watchDevices();
    await account.refresh();
    const request = account.revoke("d");
    const duplicate = account.revoke("d");
    await account.refresh();
    hold.resolve();
    await Promise.all([request, duplicate]);
    assert.equal(account.store.getState().error, fail ? "devices.revokeError" : null);
    assert.equal(account.store.getState().devices.length, fail ? 1 : 0);
    assert.equal(calls, 1);
    stop();
  });
}
test("late revoke cannot refresh another account", async () => {
  const hold = Promise.withResolvers();
  let user = "first",
    reads = 0;
  const account = createAccountStore({
    getSession: async () => ({ user: { id: user } }),
    listDevices: async () => {
      reads++;
      return [{ deviceId: user }];
    },
    revokeDevice: () => hold.promise,
  });
  const stop = account.watchDevices();
  await account.refresh();
  const revoke = account.revoke(user);
  account.clear();
  user = "second";
  await account.refresh();
  hold.resolve();
  await revoke;
  assert.equal(reads, 2);
  assert.equal(account.store.getState().devices[0].deviceId, user);
  stop();
});
