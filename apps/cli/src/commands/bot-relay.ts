import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { implement, ORPCError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { coreContract } from "@kipivo/contract/core";
import { KipivoClient, type CoreRpcClient } from "@kipivo/client";
import {
  computePublicKeyFingerprint,
  createEncryptedLinkFetch,
  fromBase64,
  generateStaticKeyPair,
  HostLinkConnector,
  importX25519PublicKey,
  MAX_RELAY_ENVELOPE_BYTES,
  NoiseIKInitiator,
  RelayEnvelopeSchema,
  toBase64,
  type RelayEnvelope,
  type StaticKeyPair,
} from "@kipivo/link";
import { cliAuthFilePath, requireCliSession, type StoredCliAuth } from "./auth.js";
import { createLocalUdsClient, readDaemonDiscovery } from "../uds-client.js";

function base(auth: StoredCliAuth) {
  const url = new URL(auth.apiUrl);
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
  )
    throw new Error("Relay requires HTTPS outside localhost");
  return url.origin + url.pathname.replace(/\/+$/, "") + "/api/relay";
}
function headers(auth: StoredCliAuth) {
  return { authorization: "Bearer " + auth.accessToken, "content-type": "application/json" };
}
function keyFile(auth: StoredCliAuth, dir?: string) {
  const id = createHash("sha256")
    .update(JSON.stringify([base(auth), auth.user.id]))
    .digest("hex");
  return path.join(path.dirname(cliAuthFilePath(dir)), `link-${id}.json`);
}
async function readIdentity(auth: StoredCliAuth, dir?: string) {
  const file = keyFile(auth, dir);
  if (!fs.existsSync(file)) throw new Error("Run kipivo host identity first on this computer");
  const { deviceId, jwk } = JSON.parse(fs.readFileSync(file, "utf8")) as {
    deviceId: string;
    jwk: import("node:crypto").webcrypto.JsonWebKey;
  };
  const privateKey = await crypto.subtle.importKey("jwk", jwk, { name: "X25519" }, false, [
    "deriveBits",
  ]);
  const publicKeyRaw = new Uint8Array(Buffer.from(jwk.x!, "base64url"));
  const keys: StaticKeyPair = {
    privateKey,
    publicKeyRaw,
    publicKeyBase64: toBase64(publicKeyRaw),
    publicKey: await importX25519PublicKey(publicKeyRaw),
    fingerprint: await computePublicKeyFingerprint(publicKeyRaw),
  };
  return { deviceId, keys };
}

// Explicit enrollment only. A login never opts a machine into remote access.
export async function linkIdentity(dir?: string, label = "Kipivo CLI") {
  const auth = await requireCliSession(dir);
  const file = keyFile(auth, dir);
  if (!fs.existsSync(file)) {
    const pair = await generateStaticKeyPair();
    const response = await fetch(new URL("auth/devices", base(auth)), {
      method: "POST",
      redirect: "error",
      headers: headers(auth),
      body: JSON.stringify({ label, surface: "cli", publicKeyFingerprint: pair.fingerprint }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error("Device registration failed: " + response.status);
    const device = (await response.json()) as { deviceId: string; publicKeyFingerprint: string };
    if (!device.deviceId || device.publicKeyFingerprint !== pair.fingerprint)
      throw new Error("Unexpected device registration");
    const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
    fs.writeFileSync(file, JSON.stringify({ deviceId: device.deviceId, jwk }), {
      mode: 0o600,
      flag: "wx",
    });
  }
  const { deviceId, keys } = await readIdentity(auth, dir);
  return {
    deviceId,
    publicKey: keys.publicKeyBase64,
    fingerprint: keys.fingerprint,
    relayUrl: base(auth),
  };
}

async function openStream(auth: StoredCliAuth, deviceId: string, signal: AbortSignal) {
  const response = await fetch(base(auth) + "/stream/" + encodeURIComponent(deviceId), {
    headers: headers(auth),
    redirect: "error",
    signal,
  });
  if (!response.ok || !response.body)
    throw new Error("Cannot open relay stream: " + response.status);
  return events(response.body, deviceId);
}
async function* events(body: ReadableStream<Uint8Array>, deviceId: string) {
  let buffer = "";
  const decoder = new TextDecoder();
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let split;
    while ((split = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      const data = block.split("\n").find((line) => line.startsWith("data:"));
      if (!data) continue;
      const envelope = RelayEnvelopeSchema.parse(JSON.parse(data.slice(5)));
      if (envelope.toDeviceId === deviceId) yield envelope;
    }
    if (buffer.length > 400000) throw new Error("Relay frame exceeds size limit");
  }
  throw new Error("Relay disconnected");
}
async function send(
  auth: StoredCliAuth,
  envelope: RelayEnvelope,
  { signal, isReply = false }: { signal: AbortSignal; isReply?: boolean },
) {
  const response = await fetch(base(auth) + "/send", {
    method: "POST",
    headers: headers(auth),
    redirect: "error",
    body: JSON.stringify(envelope),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  // A caller may have closed their CLI before the model finished. Keep serving the next session.
  if (response.status === 409 && isReply) {
    await response.body?.cancel();
    return;
  }
  if (!response.ok) throw new Error("Relay delivery failed: " + response.status);
  await response.body?.cancel();
}

interface Grant {
  workspaceId: string;
  peerId: string;
  peerKey: string;
  allowSource: boolean;
  allowRun: boolean;
  allowApproval: boolean;
}

// Never tunnel an untrusted HTTP path to the unrestricted local socket.
function limitedRouter(local: CoreRpcClient, grant: Grant, signal: AbortSignal) {
  const o = implement(coreContract);
  function verify(scope: { workspaceId?: string }, allowed = true) {
    if (signal.aborted || grant.workspaceId !== scope.workspaceId || !allowed)
      throw new ORPCError("FORBIDDEN");
  }
  return new RPCHandler({
    bots: {
      list: o.bots.list.handler(({ input }) => {
        verify(input);
        return local.bots.list(input);
      }),
      threads: o.bots.threads.handler(({ input }) => {
        verify(input);
        return local.bots.threads(input);
      }),
      history: o.bots.history.handler(async ({ input }) => {
        verify(input);
        const page = await local.bots.history(input);
        // Leave space for oRPC, the base64 tunnel body and Noise framing. Page with --before.
        let remaining = MAX_RELAY_ENVELOPE_BYTES * 0.7;
        let first = page.length;
        while (first > 0) {
          remaining -= Buffer.byteLength(JSON.stringify(page[first - 1]));
          if (remaining < 0) break;
          first--;
        }
        return page.slice(first);
      }),
      brief: o.bots.brief.handler(({ input }) => {
        verify(input);
        return local.bots.brief(input);
      }),
      ask: o.bots.ask.handler(({ input }) => {
        verify(
          input,
          !input.attachments &&
            !input.autoRoute &&
            !input.modelProfile &&
            !input.modelRevision &&
            (!(input.search || input.smartSearch) || grant.allowSource),
        );
        return local.bots.ask(input);
      }),
      execute: o.bots.execute.handler(({ input }) => {
        verify(input, grant.allowRun);
        return local.bots.execute({ ...input, remoteDeviceId: grant.peerId });
      }),
    },
    runs: {
      list: o.runs.list.handler(({ input }) => {
        verify(input);
        return local.runs.list(input);
      }),
    },
    approvals: {
      list: o.approvals.list.handler(({ input }) => {
        verify(input, grant.allowApproval);
        return local.approvals.list(input);
      }),
    },
    commands: {
      execute: o.commands.execute.handler(({ input }) => {
        verify(
          input,
          grant.allowApproval &&
            input.body.type === "approval.respond" &&
            input.body.scopeGrant !== "run",
        );
        return local.commands.execute({ ...input, clientKind: "remote", deviceId: grant.peerId });
      }),
    },
  });
}

export async function publishBots(
  dir: string | undefined,
  grant: Grant,
  { signal, ready }: { signal: AbortSignal; ready: () => void },
) {
  const auth = await requireCliSession(dir);
  const { keys, deviceId } = await readIdentity(auth, dir);
  if (deviceId === grant.peerId) throw new Error("Choose a different peer device");
  const pub = fromBase64(grant.peerKey);
  await importX25519PublicKey(pub);
  const local = createLocalUdsClient(readDaemonDiscovery(dir));
  if (!(await local.bots.list({ workspaceId: grant.workspaceId })).length)
    throw new Error("Unknown Bot workspace");
  const router = limitedRouter(local, grant, signal);
  const connector = await HostLinkConnector.create({
    hostId: deviceId,
    hostDeviceId: deviceId,
    hostLabel: "Kipivo Host",
    relayUrl: base(auth),
    staticKeys: keys,
    async dispatchLocalRequest(req) {
      const result = await router.handle(req, { prefix: "/rpc" });
      if (!result.response) return new Response(null, { status: 403 });
      const body = await result.response.arrayBuffer();
      if (body.byteLength > MAX_RELAY_ENVELOPE_BYTES * 0.73)
        return new Response(null, { status: 413 });
      return new Response(body, {
        status: result.response.status,
        headers: result.response.headers,
      });
    },
  });
  connector.peers.authorize({
    deviceId: grant.peerId,
    label: "Pinned peer",
    surface: "cli",
    staticPublicKeyBase64: grant.peerKey,
    fingerprint: await computePublicKeyFingerprint(pub),
    scopes: [
      "task:read",
      ...(grant.allowRun ? ["task:create" as const] : []),
      ...(grant.allowApproval ? ["approval:respond" as const] : []),
    ],
    pairedAt: new Date().toISOString(),
    revokedAt: null,
  });
  let active: string | undefined;
  try {
    const incoming = await openStream(auth, deviceId, signal);
    ready();
    for await (const env of incoming) {
      if (signal.aborted) break;
      if (env.fromDeviceId !== grant.peerId || (env.phase !== "ik_m1" && env.phase !== "transport"))
        continue;
      let reply;
      try {
        const result = await connector.handleRelayEnvelope(env);
        reply = result.reply;
        if (env.phase === "ik_m1") {
          if (active && active !== env.sessionId) connector.closeSession(active);
          active = env.sessionId;
        }
      } catch {
        continue;
      }
      if (reply && !signal.aborted) await send(auth, reply, { signal, isReply: true });
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    connector.revokePeer(grant.peerId);
  }
}

export async function connectRemote(options: {
  dir?: string;
  url: string;
  hostId: string;
  hostKey: string;
  signal?: AbortSignal;
}) {
  const auth = await requireCliSession(options.dir);
  if (options.url.replace(/\/+$/, "") !== base(auth))
    throw new Error("Use the relay URL of the signed-in API");
  const { deviceId, keys } = await readIdentity(auth, options.dir);
  if (deviceId === options.hostId) throw new Error("Choose a different host device");
  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(120000),
    ...(options.signal ? [options.signal] : []),
  ]);
  const sessionId = randomUUID();
  try {
    const inbox = await openStream(auth, deviceId, signal);
    async function exchange(phase: "ik_m1" | "transport", bytes: Uint8Array) {
      await send(
        auth,
        {
          v: 1,
          envelopeId: randomUUID(),
          sessionId,
          fromDeviceId: deviceId,
          toDeviceId: options.hostId,
          phase,
          ciphertextBase64: toBase64(bytes),
          sentAt: new Date().toISOString(),
        },
        { signal },
      );
      while (true) {
        const next = await inbox.next();
        if (next.done) throw new Error("Relay stream closed");
        const env = next.value;
        if (
          env.fromDeviceId === options.hostId &&
          env.sessionId === sessionId &&
          env.phase === (phase === "ik_m1" ? "ik_m2" : "transport")
        )
          return fromBase64(env.ciphertextBase64);
      }
    }
    const initiator = new NoiseIKInitiator(keys, fromBase64(options.hostKey));
    const { session } = await initiator.readMessage2(
      await exchange("ik_m1", await initiator.writeMessage1()),
    );
    let reply: Uint8Array | undefined;
    const fetchImpl = createEncryptedLinkFetch({
      session,
      transport: {
        async sendCiphertext(data) {
          reply = await exchange("transport", data);
        },
        async receiveCiphertext() {
          if (!reply) throw new Error("Missing host reply");
          const bytes = reply;
          reply = undefined;
          return bytes;
        },
      },
    });
    const client = new KipivoClient({
      fetchImpl,
      clientKind: "remote",
      clientName: "kipivo-cli",
      clientVersion: "0.0.1-canary.0",
      deviceId,
    });
    return {
      client: client.rpc,
      clientKind: "remote" as const,
      async close() {
        session.close();
        controller.abort();
      },
    };
  } catch (error) {
    controller.abort();
    throw error;
  }
}
