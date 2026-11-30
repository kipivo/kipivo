import { expect, test } from "bun:test";
import {
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { createFlyProvider } from "./fly";

test("Fly cold starts with an encrypted volume, suspends, resumes and destroys without sending sensitive plaintext", async () => {
  const target = { id: Bun.randomUUIDv7(), runnerId: Bun.randomUUIDv7() };
  const projectId = Bun.randomUUIDv7();
  const registration = {
    runnerToken: "kr_mock_guest_secret",
    controlPlaneUrl: "https://control.example",
    leaseUntil: new Date(Date.now() + 60_000),
  };
  const key = generateKeyPairSync("x25519");
  const publicKey = key.publicKey.export({ type: "spki", format: "der" }).toString("base64url");
  let machine: Record<string, unknown> | undefined;
  let volume: Record<string, unknown> | undefined;
  let human = false;
  const called: string[] = [];
  const request = (async (url: URL, init: RequestInit) => {
    expect(url.origin).toBe("https://api.machines.dev");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer test-app-token");
    const path = url.pathname.replace("/v1/apps/kipivo-test/", "");
    called.push(`${init.method} ${path}`);
    const body = init.body ? JSON.parse(String(init.body)) : {};
    expect(JSON.stringify(body)).not.toContain(registration.runnerToken);
    const ok = () => new Response(null, { status: 204 });
    switch (path) {
      case "machines":
        if (init.method === "GET") return Response.json(machine ? [machine] : []);
        expect(body.config.mounts).toEqual([{ volume: "vol_test", path: "/var/lib/kipivo" }]);
        expect(body.config.env).toEqual({ KIPIVO_SANDBOX_METERED: "1" });
        expect(body.config.services).toBeUndefined();
        machine = { id: "vm_test", state: "created", ...body };
        return Response.json(machine);
      case "volumes":
        if (init.method === "GET") return Response.json(volume ? [volume] : []);
        volume = { ...body, id: "vol_test", attached_machine_id: null };
        return Response.json(volume);
      case "machines/vm_test/start":
        machine!.state = "started";
        volume!.attached_machine_id = "vm_test";
        return ok();
      case "machines/vm_test/stop":
        machine!.state = "stopped";
        return ok();
      case "machines/vm_test/wait":
        expect(machine!.state).toBe(url.searchParams.get("state")!);
        return ok();
      case "machines/vm_test":
        expect(init.method).toBe("DELETE");
        machine = undefined;
        volume!.attached_machine_id = null;
        return ok();
      case "volumes/vol_test":
        expect(init.method).toBe("DELETE");
        volume = undefined;
        return ok();
      case "machines/vm_test/exec": {
        if (body.cmd === "/usr/local/bin/kipivo-fly-key") {
          return Response.json({ stdout: JSON.stringify(publicKey) });
        }
        expect(body.cmd).toBe("/usr/local/bin/kipivo-fly-rpc");
        const envelope = JSON.parse(body.stdin);
        const client = createPublicKey({
          key: Buffer.from(envelope.key, "base64url"),
          format: "der",
          type: "spki",
        });
        const shared = diffieHellman({ privateKey: key.privateKey, publicKey: client });
        const derive = (direction: string) =>
          Buffer.from(
            hkdfSync(
              "sha256",
              shared,
              "kipivo-fly-rpc-v1",
              `${envelope.requestId}:${direction}`,
              32,
            ),
          );
        const decipher = createDecipheriv(
          "aes-256-gcm",
          derive("request"),
          Buffer.from(envelope.iv, "base64url"),
        );
        decipher.setAuthTag(Buffer.from(envelope.tag, "base64url"));
        const { op, data } = JSON.parse(
          Buffer.concat([
            decipher.update(Buffer.from(envelope.data, "base64url")),
            decipher.final(),
          ]).toString("utf8"),
        );
        const result = () => {
          switch (op) {
            case "configure":
              expect(data.runner_token).toBe(registration.runnerToken);
              expect(data.runner_id).toBe(target.runnerId);
              return null;
            case "renew":
              expect(data.leaseUntil).toBe(registration.leaseUntil.toISOString());
              return null;
            case "prepare":
              expect(data.project_id).toBe(projectId);
              return `/var/lib/kipivo/executor/repositories/${projectId}`;
            case "browser":
              return data.op === "status" ? { ok: true, result: { leaseActive: human } } : data;
            default:
              throw new Error("Unexpected guest operation");
          }
        };
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", derive("response"), iv);
        const encoded = Buffer.concat([
          cipher.update(JSON.stringify({ value: result() })),
          cipher.final(),
        ]);
        return Response.json({
          stdout: JSON.stringify({
            iv: iv.toString("base64url"),
            tag: cipher.getAuthTag().toString("base64url"),
            data: encoded.toString("base64url"),
          }),
        });
      }
      default:
        throw new Error("Unexpected Fly mock request");
    }
  }) as unknown as typeof fetch;
  const provider = createFlyProvider({
    app: "kipivo-test",
    region: "nrt",
    image: `registry.fly.io/kipivo/sandbox@sha256:${"a".repeat(64)}`,
    token: "test-app-token",
    volumeSizeGb: 10,
    fetch: request,
  });
  await provider.start(target, registration);
  expect(
    await provider.prepare(target, {
      id: projectId,
      repoUrl: "https://git.example/repo.git",
      defaultBranch: "main",
    }),
  ).toBe(`/var/lib/kipivo/executor/repositories/${projectId}`);
  human = true;
  expect(await provider.suspend(target)).toBeFalse();
  human = false;
  expect(await provider.suspend(target)).toBeTrue();
  await provider.start(target, registration);
  await provider.renew!(target, registration.leaseUntil);
  expect(await provider.browser(target, { op: "snapshot" })).toEqual({ op: "snapshot" });
  await provider.destroy!(target);
  expect(machine).toBeUndefined();
  expect(volume).toBeUndefined();
  expect(called.filter((call) => call === "POST volumes")).toHaveLength(1);
  expect(called.filter((call) => call === "POST machines/vm_test/start")).toHaveLength(2);
});
