import { expect, test } from "bun:test";
import { id } from "@kipivo/protocol";
import { pushTokens } from "@kipivo/db/schema";
import { runTransaction, transitionRun } from "../src/runs";
import { FixtureRunner, harness, login, rpc, scenario, waitFor } from "./harness";

const android = "ExponentPushToken[android-test-token]";
const ios = "ExpoPushToken[ios-test-token]";

test("registers with a signed bearer and scopes deletion to the current token owner", async () => {
  const app = await harness();
  try {
    const first = await login(app.url);
    const second = await login(app.url);
    const client = rpc(app.url, { authorization: `Bearer ${first.signedToken}` });
    await expect(
      rpc(app.url).pushTokens.register({ token: ios, platform: "ios" }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      client.pushTokens.register({ token: "invalid", platform: "ios" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const input = { token: ios, platform: "ios" } as const;
    await client.pushTokens.register(input);
    const [initial] = await app.db.select().from(pushTokens);
    expect(id.safeParse(initial?.id).success).toBe(true);
    await client.pushTokens.register(input);
    await second.client.pushTokens.unregister({ token: ios });
    expect(await app.db.select().from(pushTokens)).toEqual([initial!]);
    await second.client.pushTokens.register(input);
    await client.pushTokens.unregister({ token: ios });
    const [transferred] = await app.db.select().from(pushTokens);
    expect(transferred?.id).toBe(initial?.id);
    expect(transferred?.userId).not.toBe(initial?.userId);
    await second.client.pushTokens.unregister({ token: ios });
    await second.client.pushTokens.unregister({ token: ios });
    expect(await app.db.select().from(pushTokens)).toEqual([]);
  } finally {
    await app.close();
  }
});

test("pushes committed review and failure transitions only to the run owner", async () => {
  const deliveries: { data: { task_id: string; run_id: string }; to: string; body: string }[] = [];
  const warnings: unknown[] = [];
  const app = await harness({
    push: {
      fetch: async (endpoint, init) => {
        expect(String(endpoint)).toBe("https://exp.host/--/api/v2/push/send");
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-expo-access");
        const batch = JSON.parse(String(init?.body)) as typeof deliveries;
        for (const item of batch) {
          const run = await actor.client.runs.get({ runId: item.data.run_id });
          expect(["awaiting_review", "failed"]).toContain(run.status);
        }
        deliveries.push(...batch);
        return batch[0]?.body.includes("failed")
          ? new Response(null, { status: 503 })
          : Response.json({ data: batch.map(() => ({ status: "ok" })) });
      },
      warn: (fields) => warnings.push(fields),
      accessToken: "test-expo-access",
    },
  });
  const actor = await scenario(app.url);
  const runner = new FixtureRunner(app.url, actor.headers);
  try {
    const other = await login(app.url);
    await other.client.pushTokens.register({ token: android, platform: "android" });
    await actor.client.pushTokens.register({ token: ios, platform: "ios" });
    await runner.hello();
    const review = await actor.create();
    await runner.take("run.start", review.id);
    runner.send("accepted", { run_id: review.id });
    await actor.waitStatus(review.id, "running");
    await expect(
      runTransaction(
        app.db,
        (run) =>
          deliveries.push({
            to: "rollback",
            data: { run_id: run.id, task_id: run.taskId },
            body: "",
          }),
        async (tx, collect) => {
          await transitionRun(tx, review.id, "running", "failed", {}, collect);
          throw new Error("rollback");
        },
      ),
    ).rejects.toThrow("rollback");
    expect(await actor.read(review.id)).toMatchObject({ status: "running" });
    expect(deliveries).toEqual([]);
    runner.send("diff", { run_id: review.id });
    runner.send("checks", { run_id: review.id });
    runner.send("finished", { run_id: review.id });
    runner.send("finished", { run_id: review.id });
    await actor.waitStatus(review.id, "awaiting_review");
    const failed = await actor.create();
    await runner.take("run.start", failed.id);
    runner.send("accepted", { run_id: failed.id });
    runner.send("failed", { run_id: failed.id });
    await actor.waitStatus(failed.id, "failed");
    await waitFor(
      () => warnings.length,
      (count) => count > 0,
      "push failure log",
    );
    expect(warnings).toEqual([{ event: "expo_push_failed", runId: failed.id, code: 503 }]);
    expect(deliveries.map(({ to, data }) => ({ to, data }))).toEqual([
      { to: ios, data: { task_id: actor.task.id, run_id: review.id } },
      { to: ios, data: { task_id: actor.task.id, run_id: failed.id } },
    ]);
  } finally {
    runner.close();
    await app.close();
  }
});

test("allows native GitHub OAuth for the app scheme and rejects other callbacks", async () => {
  const app = await harness({
    github: { clientId: "test-client-id", clientSecret: "test-client-secret" },
  });
  try {
    const login = (callbackURL: string) =>
      fetch(new URL("/api/auth/sign-in/social", app.url), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "expo-origin": "kipivo-mobile://",
          "x-skip-oauth-proxy": "true",
        },
        body: JSON.stringify({ provider: "github", callbackURL }),
      });
    expect((await login("unauthorized-app://sign-in")).status).toBe(403);
    const response = await login("kipivo-mobile://sign-in");
    expect(response.status).toBe(200);
    const { url } = (await response.json()) as { url: string };
    expect(new URL(url).origin).toBe("https://github.com");
    const proxy = new URL("/api/auth/expo-authorization-proxy", app.url);
    proxy.searchParams.set("authorizationURL", url);
    const redirect = await fetch(proxy, { redirect: "manual" });
    expect(redirect.headers.get("location")).toBe(url);
  } finally {
    await app.close();
  }
});
