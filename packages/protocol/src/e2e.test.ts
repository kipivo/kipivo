import { describe, expect, it } from "vitest";
import {
  createPairingPayload,
  generateDeviceIdentity,
  openRelayEnvelope,
  sealRelayEnvelope,
  verifyPairingPayload,
} from "./e2e.js";

describe("relay e2e pairing and sealed envelopes", () => {
  it("signs and verifies pairing payloads and rejects expired or tampered ones", async () => {
    const runner = await generateDeviceIdentity("desktop-runner-1");
    const payload = await createPairingPayload(runner, "runner", "wss://relay.kipivo.com", 60_000);
    expect(await verifyPairingPayload(payload)).toBe(true);
    expect(await verifyPairingPayload(payload, payload.expiresAt + 1)).toBe(false);
    expect(await verifyPairingPayload({ ...payload, relayUrl: "wss://evil.example" })).toBe(false);
  });

  it("seals and opens encrypted envelopes end-to-end and rejects tampering or wrong recipient", async () => {
    const runner = await generateDeviceIdentity("desktop-runner-1");
    const phone = await generateDeviceIdentity("mobile-device-1");
    const other = await generateDeviceIdentity("other-device-2");
    const text = JSON.stringify({ type: "turn", prompt: "check build status" });
    const msg = new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;

    const env = await sealRelayEnvelope(phone, runner.deviceId, runner.boxPublicKey, msg);
    const opened = await openRelayEnvelope(runner, phone.signPublicKey, env);
    expect(new TextDecoder().decode(opened)).toBe(text);

    await expect(openRelayEnvelope(other, phone.signPublicKey, env)).rejects.toThrow();
    await expect(
      openRelayEnvelope(runner, phone.signPublicKey, {
        ...env,
        ciphertext: env.ciphertext.slice(0, -2) + "AA",
      }),
    ).rejects.toThrow();
  });
});
