import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createEncryptedLinkFetch,
  decodePairingUri,
  fromBase64,
  generateStaticKeyPair,
  NoiseIKInitiator,
  NoiseXXInitiator,
  toBase64,
} from "@kipivo/link";
import { HostLinkConnector } from "./link-host.js";
import { startDaemon } from "./server.js";

function dispatchToLocalUds(
  socketPath: string,
  token: string,
): (req: Request) => Promise<Response> {
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const bodyBuf =
      req.method === "GET" || req.method === "HEAD"
        ? undefined
        : Buffer.from(await req.arrayBuffer());
    const headers: Record<string, string> = {};
    req.headers.forEach((value, key) => {
      headers[key] = value;
    });
    headers.authorization = `Bearer ${token}`;

    return new Promise<Response>((resolve, reject) => {
      const clientReq = http.request(
        {
          socketPath,
          method: req.method,
          path: `${url.pathname}${url.search}`,
          headers,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            const resHeaders = new Headers();
            for (const [key, value] of Object.entries(res.headers)) {
              if (Array.isArray(value)) resHeaders.set(key, value.join(", "));
              else if (value !== undefined) resHeaders.set(key, value);
            }
            resolve(
              new Response(Buffer.concat(chunks), {
                status: res.statusCode ?? 500,
                headers: resHeaders,
              }),
            );
          });
        },
      );
      clientReq.on("error", reject);
      if (bodyBuf && bodyBuf.byteLength > 0) clientReq.write(bodyBuf);
      clientReq.end();
    });
  };
}

test("HostLinkConnector pairs remote device via Noise XX, reconnects via Noise IK, serves Core oRPC over E2EE, and enforces instant revocation", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-link-host-"));
  const daemon = await startDaemon({ stateDir, hostId: "host_mbp_link" });

  try {
    const connector = await HostLinkConnector.create({
      hostId: daemon.info.hostId,
      hostLabel: "MacBook Pro Host",
      hostDeviceId: "dev_host_01",
      relayUrl: "https://api.kipivo.dev/api/relay",
      dispatchLocalRequest: dispatchToLocalUds(daemon.info.socketPath, daemon.info.token),
    });

    // 1. Host generates QR pairing ticket
    const { uri } = connector.createPairingTicket({ surface: "cli" });
    const ticket = decodePairingUri(uri);

    // 2. Remote CLI completes Noise XX pairing
    const cliKeys = await generateStaticKeyPair();
    const xxInit = new NoiseXXInitiator(cliKeys);
    const m1 = await xxInit.writeMessage1(new TextEncoder().encode(ticket.pairingCode));
    const res1 = await connector.handleRelayEnvelope({
      v: 1,
      envelopeId: "env_xx_1",
      fromDeviceId: "dev_remote_cli",
      toDeviceId: connector.hostDeviceId,
      sessionId: "sess_xx",
      phase: "xx_m1",
      sentAt: new Date().toISOString(),
      ciphertextBase64: toBase64(m1),
    });
    assert.ok(res1.reply);
    await xxInit.readMessage2(fromBase64(res1.reply.ciphertextBase64));

    const { message: m3, completed: cliPaired } = await xxInit.writeMessage3(
      new TextEncoder().encode("Workstation CLI"),
    );
    const res3 = await connector.handleRelayEnvelope({
      v: 1,
      envelopeId: "env_xx_3",
      fromDeviceId: "dev_remote_cli",
      toDeviceId: connector.hostDeviceId,
      sessionId: "sess_xx",
      phase: "xx_m3",
      sentAt: new Date().toISOString(),
      ciphertextBase64: toBase64(m3),
    });
    assert.equal(res3.sasCode, cliPaired.sasCode);
    assert.equal(res3.pairedPeer?.deviceId, "dev_remote_cli");

    // 3. Reconnect with 1-RTT Noise IK using pinned host static public key from QR ticket
    const ikInit = new NoiseIKInitiator(cliKeys, fromBase64(ticket.hostStaticPublicKeyBase64));
    const ikM1 = await ikInit.writeMessage1();
    const ikRes = await connector.handleRelayEnvelope({
      v: 1,
      envelopeId: "env_ik_1",
      fromDeviceId: "dev_remote_cli",
      toDeviceId: connector.hostDeviceId,
      sessionId: "sess_ik_live",
      phase: "ik_m1",
      sentAt: new Date().toISOString(),
      ciphertextBase64: toBase64(ikM1),
    });
    assert.ok(ikRes.reply);
    const cliLive = await ikInit.readMessage2(fromBase64(ikRes.reply.ciphertextBase64));
    assert.equal(cliLive.sasCode, ikRes.sasCode);

    // 4. Call live Core Daemon oRPC /rpc/health over E2EE tunnel
    let bufferedReply: Uint8Array | null = null;
    const encryptedFetch = createEncryptedLinkFetch({
      session: cliLive.session,
      transport: {
        async sendCiphertext(ct) {
          const out = await connector.handleRelayEnvelope({
            v: 1,
            envelopeId: "env_rpc_1",
            fromDeviceId: "dev_remote_cli",
            toDeviceId: connector.hostDeviceId,
            sessionId: "sess_ik_live",
            phase: "transport",
            sentAt: new Date().toISOString(),
            ciphertextBase64: toBase64(ct),
          });
          assert.ok(out.reply);
          bufferedReply = fromBase64(out.reply.ciphertextBase64);
        },
        async receiveCiphertext() {
          if (!bufferedReply) throw new Error("Missing reply");
          const out = bufferedReply;
          bufferedReply = null;
          return out;
        },
      },
    });

    const healthRes = await encryptedFetch("http://kipivo.local/rpc/health", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { json: { status: string; hostId: string } };
    assert.equal(healthJson.json.status, "ok");
    assert.equal(healthJson.json.hostId, "host_mbp_link");

    // 5. Instant local revocation cuts active session & blocks Noise IK reconnect
    assert.equal(connector.revokePeer("dev_remote_cli"), true);
    assert.equal(connector.getActiveSession("sess_ik_live"), null);

    const ikInitRevoked = new NoiseIKInitiator(
      cliKeys,
      fromBase64(ticket.hostStaticPublicKeyBase64),
    );
    const ikM1Revoked = await ikInitRevoked.writeMessage1();
    await assert.rejects(
      () =>
        connector.handleRelayEnvelope({
          v: 1,
          envelopeId: "env_ik_revoked",
          fromDeviceId: "dev_remote_cli",
          toDeviceId: connector.hostDeviceId,
          sessionId: "sess_ik_blocked",
          phase: "ik_m1",
          sentAt: new Date().toISOString(),
          ciphertextBase64: toBase64(ikM1Revoked),
        }),
      /DEVICE_REVOKED/,
    );
  } finally {
    await daemon.stop("link-host test complete");
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
