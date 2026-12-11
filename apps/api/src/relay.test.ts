import assert from "node:assert/strict";
import test from "node:test";
import {
  createEncryptedLinkFetch,
  fromBase64,
  generateStaticKeyPair,
  handleEncryptedRpcCiphertext,
  NoiseXXInitiator,
  NoiseXXResponder,
  type RelayEnvelope,
  toBase64,
} from "@kipivo/link";
import { createCloudApiApp } from "./app.js";
import { StatelessRelayHub } from "./relay/hub.js";

async function readNextSseEnvelope(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  bufferRef: { text: string },
): Promise<RelayEnvelope> {
  const decoder = new TextDecoder();
  while (true) {
    const sepIdx = bufferRef.text.indexOf("\n\n");
    if (sepIdx !== -1) {
      const block = bufferRef.text.slice(0, sepIdx);
      bufferRef.text = bufferRef.text.slice(sepIdx + 2);
      const dataLine = block.split("\n").find((line) => line.startsWith("data: "));
      if (dataLine) {
        return JSON.parse(dataLine.slice("data: ".length)) as RelayEnvelope;
      }
      continue;
    }
    const { value, done } = await reader.read();
    if (done) throw new Error("SSE stream closed unexpectedly");
    bufferRef.text += decoder.decode(value, { stream: true });
  }
}

test("apps/api stateless relay forwards Noise E2EE envelopes with zero plaintext, returns HOST_OFFLINE when offline, and cuts revoked devices immediately", async () => {
  const observedEnvelopes: RelayEnvelope[] = [];
  const relayHub = new StatelessRelayHub({
    onForwarded(env) {
      observedEnvelopes.push(env);
    },
  });
  const app = createCloudApiApp({ relayHub });

  // 1. Sign up user and register host + mobile device
  const signUpRes = await app.fetch(
    new Request("http://cloud.local/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "relay@kipivo.dev",
        password: "local-first-password-2026",
        name: "Relay Owner",
      }),
    }),
  );
  assert.equal(signUpRes.status, 200);
  const token = signUpRes.headers.get("x-kipivo-access-token");
  assert.ok(token);

  const hostKeys = await generateStaticKeyPair();
  const phoneKeys = await generateStaticKeyPair();

  const registerDevice = async (label: string, surface: "desktop" | "mobile", fp: string) => {
    const res = await app.fetch(
      new Request("http://cloud.local/api/auth/devices", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ label, surface, publicKeyFingerprint: fp }),
      }),
    );
    assert.equal(res.status, 200);
    return (await res.json()) as { deviceId: string };
  };

  const hostDevice = await registerDevice("MacBook Host", "desktop", hostKeys.fingerprint);
  const phoneDevice = await registerDevice("iPhone 16", "mobile", phoneKeys.fingerprint);

  // 2. Sending while host is offline MUST fail immediately with 409 HOST_OFFLINE (no offline queue!)
  const offlineRes = await app.fetch(
    new Request("http://cloud.local/api/relay/send", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        v: 1,
        envelopeId: "env_offline_1",
        fromDeviceId: phoneDevice.deviceId,
        toDeviceId: hostDevice.deviceId,
        sessionId: "sess_link_01",
        phase: "xx_m1",
        sentAt: new Date().toISOString(),
        ciphertextBase64: toBase64(new Uint8Array([1, 2, 3, 4])),
      }),
    }),
  );
  assert.equal(offlineRes.status, 409);
  const offlineBody = (await offlineRes.json()) as { ok: false; code: string };
  assert.equal(offlineBody.code, "HOST_OFFLINE");

  // 3. Connect both host and phone to stateless SSE relay streams
  const hostStreamRes = await app.fetch(
    new Request(`http://cloud.local/api/relay/stream/${hostDevice.deviceId}`, {
      headers: { authorization: `Bearer ${token}` },
    }),
  );
  const phoneStreamRes = await app.fetch(
    new Request(`http://cloud.local/api/relay/stream/${phoneDevice.deviceId}`, {
      headers: { authorization: `Bearer ${token}` },
    }),
  );
  assert.equal(hostStreamRes.status, 200);
  assert.equal(phoneStreamRes.status, 200);

  const hostReader = hostStreamRes.body!.getReader();
  const phoneReader = phoneStreamRes.body!.getReader();
  const hostBuf = { text: "" };
  const phoneBuf = { text: "" };

  const sendEnvelope = async (env: RelayEnvelope) => {
    const res = await app.fetch(
      new Request("http://cloud.local/api/relay/send", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(env),
      }),
    );
    assert.equal(res.status, 200);
  };

  // 4. Complete Noise XX pairing through the stateless relay
  const initiator = new NoiseXXInitiator(phoneKeys);
  const responder = new NoiseXXResponder(hostKeys);
  const sessionId = "sess_link_01";

  const m1 = await initiator.writeMessage1(new TextEncoder().encode("PAIR_999"));
  await sendEnvelope({
    v: 1,
    envelopeId: "env_m1",
    fromDeviceId: phoneDevice.deviceId,
    toDeviceId: hostDevice.deviceId,
    sessionId,
    phase: "xx_m1",
    sentAt: new Date().toISOString(),
    ciphertextBase64: toBase64(m1),
  });
  const hostGotM1 = await readNextSseEnvelope(hostReader, hostBuf);
  await responder.readMessage1(fromBase64(hostGotM1.ciphertextBase64));

  const m2 = await responder.writeMessage2();
  await sendEnvelope({
    v: 1,
    envelopeId: "env_m2",
    fromDeviceId: hostDevice.deviceId,
    toDeviceId: phoneDevice.deviceId,
    sessionId,
    phase: "xx_m2",
    sentAt: new Date().toISOString(),
    ciphertextBase64: toBase64(m2),
  });
  const phoneGotM2 = await readNextSseEnvelope(phoneReader, phoneBuf);
  await initiator.readMessage2(fromBase64(phoneGotM2.ciphertextBase64));

  const { message: m3, completed: phoneCompleted } = await initiator.writeMessage3();
  await sendEnvelope({
    v: 1,
    envelopeId: "env_m3",
    fromDeviceId: phoneDevice.deviceId,
    toDeviceId: hostDevice.deviceId,
    sessionId,
    phase: "xx_m3",
    sentAt: new Date().toISOString(),
    ciphertextBase64: toBase64(m3),
  });
  const hostGotM3 = await readNextSseEnvelope(hostReader, hostBuf);
  const hostCompleted = await responder.readMessage3(fromBase64(hostGotM3.ciphertextBase64));
  assert.equal(phoneCompleted.sasCode, hostCompleted.sasCode);

  // 5. Tunnel an encrypted business command through the stateless relay
  const encryptedFetch = createEncryptedLinkFetch({
    session: phoneCompleted.session,
    transport: {
      async sendCiphertext(ct) {
        await sendEnvelope({
          v: 1,
          envelopeId: "env_rpc_req",
          fromDeviceId: phoneDevice.deviceId,
          toDeviceId: hostDevice.deviceId,
          sessionId,
          phase: "transport",
          sentAt: new Date().toISOString(),
          ciphertextBase64: toBase64(ct),
        });
        const hostGotReq = await readNextSseEnvelope(hostReader, hostBuf);
        const replyCt = await handleEncryptedRpcCiphertext({
          session: hostCompleted.session,
          ciphertext: fromBase64(hostGotReq.ciphertextBase64),
          dispatchLocalRequest: async (req) => {
            const payload = await req.text();
            return new Response(JSON.stringify({ ok: true, received: payload }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          },
        });
        await sendEnvelope({
          v: 1,
          envelopeId: "env_rpc_res",
          fromDeviceId: hostDevice.deviceId,
          toDeviceId: phoneDevice.deviceId,
          sessionId,
          phase: "transport",
          sentAt: new Date().toISOString(),
          ciphertextBase64: toBase64(replyCt),
        });
      },
      async receiveCiphertext() {
        const phoneGotRes = await readNextSseEnvelope(phoneReader, phoneBuf);
        return fromBase64(phoneGotRes.ciphertextBase64);
      },
    },
  });

  const rpcRes = await encryptedFetch("http://kipivo.local/rpc/commands/execute", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ secretWorkspace: "ZERO_KNOWLEDGE_PROOF_PROMPT" }),
  });
  assert.equal(rpcRes.status, 200);
  const rpcJson = (await rpcRes.json()) as { ok: boolean; received: string };
  assert.equal(rpcJson.ok, true);
  assert.equal(rpcJson.received.includes("ZERO_KNOWLEDGE_PROOF_PROMPT"), true);

  // 6. Verify relay saw ZERO plaintext in every forwarded envelope
  assert.equal(observedEnvelopes.length, 5);
  for (const env of observedEnvelopes) {
    const raw = JSON.stringify(env);
    const decodedBytes = Buffer.from(env.ciphertextBase64, "base64").toString("utf8");
    assert.equal(raw.includes("ZERO_KNOWLEDGE_PROOF_PROMPT"), false);
    assert.equal(decodedBytes.includes("ZERO_KNOWLEDGE_PROOF_PROMPT"), false);
    assert.equal(decodedBytes.includes("/rpc/commands/execute"), false);
  }

  // 7. Instant revocation via Web/API cuts phone stream and blocks further relay sends
  const revokeRes = await app.fetch(
    new Request(`http://cloud.local/api/auth/devices/${phoneDevice.deviceId}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    }),
  );
  assert.equal(revokeRes.status, 200);
  assert.equal(relayHub.isOnline(phoneDevice.deviceId, phoneDevice.deviceId), false);

  const afterRevokeRes = await app.fetch(
    new Request("http://cloud.local/api/relay/send", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        v: 1,
        envelopeId: "env_after_revoke",
        fromDeviceId: phoneDevice.deviceId,
        toDeviceId: hostDevice.deviceId,
        sessionId,
        phase: "transport",
        sentAt: new Date().toISOString(),
        ciphertextBase64: toBase64(new Uint8Array([9, 9, 9])),
      }),
    }),
  );
  assert.equal(afterRevokeRes.status, 403);
  const afterRevokeBody = (await afterRevokeRes.json()) as { code: string };
  assert.equal(afterRevokeBody.code, "DEVICE_REVOKED");

  await hostReader.cancel();
  await phoneReader.cancel();
});
