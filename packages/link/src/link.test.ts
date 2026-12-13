import assert from "node:assert/strict";
import test from "node:test";
import {
  bytesEqual,
  createEncryptedLinkFetch,
  decodeMuxFrame,
  decodePairingUri,
  encodeMuxFrame,
  encodePairingUri,
  generateStaticKeyPair,
  handleEncryptedRpcCiphertext,
  LinkChannel,
  MuxFlags,
  NoiseIKInitiator,
  NoiseIKResponder,
  NoiseXXInitiator,
  NoiseXXResponder,
  PeerAuthorizationRegistry,
  PriorityMuxScheduler,
  SmartHostTransport,
  UnsentFrameError,
} from "./index.js";

test("Noise XX pairing produces matching SAS codes, mutual fingerprints, and rejects MITM tampering", async () => {
  const hostKeys = await generateStaticKeyPair();
  const phoneKeys = await generateStaticKeyPair();

  // QR pairing ticket round-trip
  const uri = encodePairingUri({
    v: 1,
    hostId: "host_mbp_01",
    hostLabel: "MacBook Pro",
    hostStaticPublicKeyBase64: hostKeys.publicKeyBase64,
    hostFingerprint: hostKeys.fingerprint,
    pairingCode: "A1B2C3D4E5F6",
    relayUrl: "https://api.kipivo.dev/api/relay",
    expiresAt: "2026-12-11T12:00:00.000Z",
  });
  const decodedTicket = decodePairingUri(uri);
  assert.equal(decodedTicket.hostFingerprint, hostKeys.fingerprint);

  // Noise XX 3-message handshake
  const initiator = new NoiseXXInitiator(phoneKeys);
  const responder = new NoiseXXResponder(hostKeys);

  const m1 = await initiator.writeMessage1(new TextEncoder().encode("A1B2C3D4E5F6"));
  const hostGotCode = await responder.readMessage1(m1);
  assert.equal(new TextDecoder().decode(hostGotCode), "A1B2C3D4E5F6");

  const m2 = await responder.writeMessage2();
  await initiator.readMessage2(m2);

  const { message: m3, completed: clientDone } = await initiator.writeMessage3(
    new TextEncoder().encode("iphone-16-pro"),
  );
  const hostDone = await responder.readMessage3(m3);

  assert.equal(clientDone.remoteFingerprint, hostKeys.fingerprint);
  assert.equal(hostDone.remoteFingerprint, phoneKeys.fingerprint);
  assert.equal(clientDone.sasCode, hostDone.sasCode);
  assert.equal(bytesEqual(clientDone.handshakeHash, hostDone.handshakeHash), true);
  assert.equal(new TextDecoder().decode(hostDone.remotePayload), "iphone-16-pro");

  // Bidirectional encrypted transport + rekey
  const secretMsg = new TextEncoder().encode("approve digest=abc123");
  const ct = await clientDone.session.encrypt(secretMsg);
  assert.equal(Buffer.from(ct).toString("utf8").includes("approve"), false);
  const pt = await hostDone.session.decrypt(ct);
  assert.equal(new TextDecoder().decode(pt), "approve digest=abc123");

  // Rekey both sides in sync
  await clientDone.session.rekeySend();
  await hostDone.session.rekeyRecv();
  const ctAfterRekey = await clientDone.session.encrypt(new TextEncoder().encode("post-rekey"));
  const ptAfterRekey = await hostDone.session.decrypt(ctAfterRekey);
  assert.equal(new TextDecoder().decode(ptAfterRekey), "post-rekey");

  // Tampering any ciphertext byte must fail AES-GCM authentication
  const tampered = new Uint8Array(ctAfterRekey);
  tampered[0] = (tampered[0] ?? 0) ^ 0xff;
  await assert.rejects(() => hostDone.session.decrypt(tampered));
});

test("Noise IK 1-RTT reconnect honors local PeerAuthorizationRegistry and instant revocation", async () => {
  const hostKeys = await generateStaticKeyPair();
  const cliKeys = await generateStaticKeyPair();
  const registry = new PeerAuthorizationRegistry();

  registry.authorize({
    deviceId: "dev_cli_01",
    label: "Remote CLI",
    surface: "cli",
    staticPublicKeyBase64: cliKeys.publicKeyBase64,
    fingerprint: cliKeys.fingerprint,
    scopes: ["task:read", "task:create", "run:cancel", "approval:respond"],
    pairedAt: "2026-12-11T10:00:00.000Z",
    revokedAt: null,
  });

  // First Noise IK reconnect succeeds
  const ikInit1 = new NoiseIKInitiator(cliKeys, hostKeys.publicKeyRaw);
  const ikResp1 = new NoiseIKResponder(hostKeys);
  const m1 = await ikInit1.writeMessage1();
  const peerInfo = await ikResp1.readMessage1(m1);
  const authCheck1 = registry.isAuthorizedFingerprint(peerInfo.remoteFingerprint);
  assert.equal(authCheck1.allowed, true);

  const { message: m2, completed: hostSession1 } = await ikResp1.writeMessage2();
  const clientSession1 = await ikInit1.readMessage2(m2);
  assert.equal(clientSession1.sasCode, hostSession1.sasCode);

  // Instant local revocation terminates active session and blocks new IK handshakes
  registry.onRevoked((deviceId) => {
    if (deviceId === "dev_cli_01") {
      hostSession1.session.close();
    }
  });
  assert.equal(registry.revoke("dev_cli_01", "2026-12-11T10:05:00.000Z"), true);
  assert.equal(hostSession1.session.closed, true);
  await assert.rejects(
    () => hostSession1.session.encrypt(new TextEncoder().encode("should fail")),
    /NoiseSession is closed/,
  );

  // Subsequent Noise IK attempt is immediately rejected before writing message 2
  const ikInit2 = new NoiseIKInitiator(cliKeys, hostKeys.publicKeyRaw);
  const ikResp2 = new NoiseIKResponder(hostKeys);
  const m1Again = await ikInit2.writeMessage1();
  const peerInfoAgain = await ikResp2.readMessage1(m1Again);
  const authCheck2 = registry.isAuthorizedFingerprint(peerInfoAgain.remoteFingerprint);
  assert.equal(authCheck2.allowed, false);
  assert.equal(authCheck2.reason, "DEVICE_REVOKED");
});

test("PriorityMuxScheduler guarantees ch=0 CONTROL frames overtake ch=2 PTY streams and ch=3 blobs", () => {
  const mux = new PriorityMuxScheduler();

  for (let i = 0; i < 20; i += 1) {
    mux.enqueue({
      channel: LinkChannel.BLOB,
      flags: MuxFlags.NONE,
      streamId: 300,
      seq: i,
      payload: new Uint8Array([3, i]),
    });
    mux.enqueue({
      channel: LinkChannel.STREAM,
      flags: MuxFlags.NONE,
      streamId: 200,
      seq: i,
      payload: new Uint8Array([2, i]),
    });
  }
  mux.enqueue({
    channel: LinkChannel.FEED,
    flags: MuxFlags.NONE,
    streamId: 100,
    seq: 1,
    payload: new Uint8Array([1, 1]),
  });
  mux.enqueue({
    channel: LinkChannel.CONTROL,
    flags: MuxFlags.FIN,
    streamId: 1,
    seq: 1,
    payload: new TextEncoder().encode("run.cancel"),
  });

  const first = mux.dequeueNext();
  assert.ok(first);
  assert.equal(first.channel, LinkChannel.CONTROL);
  assert.equal(new TextDecoder().decode(first.payload), "run.cancel");

  // Binary round-trip check
  const encoded = encodeMuxFrame(first);
  const decoded = decodeMuxFrame(encoded);
  assert.equal(decoded.channel, LinkChannel.CONTROL);
  assert.equal(decoded.streamId, 1);
  assert.equal(new TextDecoder().decode(decoded.payload), "run.cancel");

  // Next must be FEED, then all 20 STREAM, then all 20 BLOB
  const rest = mux.drain();
  assert.equal(rest[0]?.channel, LinkChannel.FEED);
  assert.equal(
    rest.slice(1, 21).every((f) => f.channel === LinkChannel.STREAM),
    true,
  );
  assert.equal(
    rest.slice(21).every((f) => f.channel === LinkChannel.BLOB),
    true,
  );
});

test("Encrypted RPC tunnel hides request/response plaintext completely from transport", async () => {
  const hostKeys = await generateStaticKeyPair();
  const clientKeys = await generateStaticKeyPair();

  const ikInit = new NoiseIKInitiator(clientKeys, hostKeys.publicKeyRaw);
  const ikResp = new NoiseIKResponder(hostKeys);
  await ikResp.readMessage1(await ikInit.writeMessage1());
  const { message: m2, completed: hostDone } = await ikResp.writeMessage2();
  const clientDone = await ikInit.readMessage2(m2);

  const wireTranscripts: Uint8Array[] = [];
  let pendingReply: Uint8Array | null = null;

  const encryptedFetch = createEncryptedLinkFetch({
    session: clientDone.session,
    transport: {
      async sendCiphertext(ct) {
        wireTranscripts.push(ct);
        pendingReply = await handleEncryptedRpcCiphertext({
          session: hostDone.session,
          ciphertext: ct,
          dispatchLocalRequest: async (req) => {
            const body = await req.text();
            return new Response(JSON.stringify({ echoedPath: new URL(req.url).pathname, body }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          },
        });
        wireTranscripts.push(pendingReply);
      },
      async receiveCiphertext() {
        if (!pendingReply) throw new Error("No reply buffered");
        const reply = pendingReply;
        pendingReply = null;
        return reply;
      },
    },
  });

  const res = await encryptedFetch("http://kipivo.local/rpc/tasks/secret-create", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "TOP_SECRET_PROMPT_42" }),
  });

  assert.equal(res.status, 200);
  const json = (await res.json()) as { echoedPath: string; body: string };
  assert.equal(json.echoedPath, "/rpc/tasks/secret-create");
  assert.equal(json.body.includes("TOP_SECRET_PROMPT_42"), true);

  // Verify eavesdropper on wire sees ZERO plaintext
  for (const wireFrame of wireTranscripts) {
    const asText = Buffer.from(wireFrame).toString("utf8");
    assert.equal(asText.includes("TOP_SECRET_PROMPT_42"), false);
    assert.equal(asText.includes("secret-create"), false);
  }
});

test("SmartHostTransport prefers LAN -> Tailscale Mesh -> Cloud Relay, rejects plaintext routes, and fails over automatically", async () => {
  const receivedFrames: Array<{ route: string; bytes: Uint8Array }> = [];
  let lanShouldFailOnSend = true;

  const transport = new SmartHostTransport([
    {
      kind: "cloud_relay",
      endpointUrl: "https://relay.kipivo.dev/api/relay",
      e2eeProtected: true,
      probe: async () => ({ reachable: true, rttMs: 48 }),
      connect: async () => ({
        async sendCiphertext(ct) {
          receivedFrames.push({ route: "cloud_relay", bytes: ct });
        },
        async receiveCiphertext() {
          return new Uint8Array([9, 9]);
        },
      }),
    },
    {
      kind: "tailscale_mesh",
      endpointUrl: "wss://100.64.0.12:4433/link",
      e2eeProtected: false, // Must be rejected by zero-trust E2EE rule!
      probe: async () => ({ reachable: true, rttMs: 12 }),
      connect: async () => ({
        async sendCiphertext() {},
        async receiveCiphertext() {
          return new Uint8Array([2]);
        },
      }),
    },
    {
      kind: "lan_direct",
      endpointUrl: "wss://192.168.1.50:4433/link",
      e2eeProtected: true,
      probe: async () => ({ reachable: true, rttMs: 2 }),
      connect: async () => ({
        async sendCiphertext(ct) {
          if (lanShouldFailOnSend) {
            throw new UnsentFrameError("LAN link dropped");
          }
          receivedFrames.push({ route: "lan_direct", bytes: ct });
        },
        async receiveCiphertext() {
          return new Uint8Array([1, 1]);
        },
      }),
    },
  ]);

  // Initial connect picks LAN direct first despite unsorted input order
  const selected = await transport.connect();
  assert.equal(selected, "lan_direct");
  assert.equal(transport.telemetry.activeRoute, "lan_direct");

  // When LAN drops on send, Tailscale (non-E2EE) is rejected and failover lands on Cloud E2EE Relay
  await transport.sendCiphertext(new Uint8Array([42, 43]));
  assert.equal(transport.telemetry.activeRoute, "cloud_relay");
  assert.equal(transport.telemetry.failoverCount, 1);
  assert.equal(receivedFrames.length, 1);
  assert.equal(receivedFrames[0]?.route, "cloud_relay");
  const reply = await transport.receiveCiphertext();
  assert.deepEqual([...reply], [9, 9]);
  lanShouldFailOnSend = false;
  assert.equal(
    transport.telemetry.attempts.some(
      (a) => a.kind === "tailscale_mesh" && a.error?.includes("non-E2EE"),
    ),
    true,
  );
});

test("failover traverses all unsent routes but never replays an uncertain delivery", async () => {
  const attempts: string[] = [];
  let unknown = false;
  const routes = (["lan_direct", "tailscale_mesh", "cloud_relay"] as const).map((kind) => ({
    kind,
    endpointUrl: kind,
    e2eeProtected: true,
    probe: async () => ({ reachable: true }),
    connect: async () => ({
      async sendCiphertext() {
        attempts.push(kind);
        if (unknown) throw new Error("unknown delivery");
        if (kind !== "cloud_relay") throw new UnsentFrameError("offline");
      },
      async receiveCiphertext() {
        return new Uint8Array();
      },
    }),
  }));
  const transport = new SmartHostTransport(routes);
  await transport.sendCiphertext(new Uint8Array([4]));
  assert.deepEqual(
    attempts,
    routes.map((r) => r.kind),
  );
  assert.equal(transport.telemetry.failoverCount, 2);
  unknown = true;
  const uncertain = new SmartHostTransport(routes);
  await assert.rejects(uncertain.sendCiphertext(new Uint8Array([5])), /unknown delivery/);
  assert.equal(attempts.length, 4);
  assert.equal(uncertain.telemetry.activeRoute, null);
});
