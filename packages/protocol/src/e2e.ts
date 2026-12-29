const ENVELOPE_INFO = new TextEncoder().encode("kipivo-relay-e2e-v1");
const encoder = new TextEncoder();

export interface DeviceIdentity {
  deviceId: string;
  signPublicKey: string; // base64url SPKI
  signPrivateKey: string; // base64url PKCS8
  boxPublicKey: string; // base64url SPKI
  boxPrivateKey: string; // base64url PKCS8
}

export interface PairingPayload {
  version: 1;
  deviceId: string;
  role: "runner" | "mobile";
  relayUrl: string;
  signPublicKey: string;
  boxPublicKey: string;
  expiresAt: number;
  signature: string;
}

export interface SealedRelayEnvelope {
  version: 1;
  senderDeviceId: string;
  recipientDeviceId: string;
  ephemeralPublicKey: string; // base64url SPKI (X25519)
  nonce: string; // base64url 12 bytes
  ciphertext: string; // base64url (ciphertext || 16-byte GCM tag)
  signature: string; // base64url Ed25519
}

function toB64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromB64Url(s: string): Uint8Array<ArrayBuffer> {
  const padded = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(padded);
  const buf = new ArrayBuffer(bin.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

type WebCryptoKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;
type WebCryptoKeyPair = { publicKey: WebCryptoKey; privateKey: WebCryptoKey };

export async function generateDeviceIdentity(deviceId?: string): Promise<DeviceIdentity> {
  const ed = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as unknown as WebCryptoKeyPair;
  const x = (await crypto.subtle.generateKey({ name: "X25519" }, true, [
    "deriveBits",
  ])) as unknown as WebCryptoKeyPair;
  const idBytes = new Uint8Array(16);
  crypto.getRandomValues(idBytes);
  return {
    deviceId: deviceId ?? toB64Url(idBytes),
    signPublicKey: toB64Url(new Uint8Array(await crypto.subtle.exportKey("spki", ed.publicKey))),
    signPrivateKey: toB64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", ed.privateKey))),
    boxPublicKey: toB64Url(new Uint8Array(await crypto.subtle.exportKey("spki", x.publicKey))),
    boxPrivateKey: toB64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", x.privateKey))),
  };
}

function pairingSigningInput(p: Omit<PairingPayload, "signature">): Uint8Array<ArrayBuffer> {
  return encoder.encode(
    JSON.stringify([
      p.version,
      p.deviceId,
      p.role,
      p.relayUrl,
      p.signPublicKey,
      p.boxPublicKey,
      p.expiresAt,
    ]),
  ) as Uint8Array<ArrayBuffer>;
}

export async function createPairingPayload(
  identity: DeviceIdentity,
  role: "runner" | "mobile",
  relayUrl: string,
  ttlMs = 5 * 60 * 1000,
): Promise<PairingPayload> {
  const unsigned: Omit<PairingPayload, "signature"> = {
    version: 1,
    deviceId: identity.deviceId,
    role,
    relayUrl,
    signPublicKey: identity.signPublicKey,
    boxPublicKey: identity.boxPublicKey,
    expiresAt: Date.now() + ttlMs,
  };
  const priv = await crypto.subtle.importKey(
    "pkcs8",
    fromB64Url(identity.signPrivateKey),
    { name: "Ed25519" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: "Ed25519" }, priv, pairingSigningInput(unsigned)),
  );
  return { ...unsigned, signature: toB64Url(sig) };
}

export async function verifyPairingPayload(
  payload: PairingPayload,
  now = Date.now(),
): Promise<boolean> {
  if (payload.version !== 1 || payload.expiresAt <= now) return false;
  try {
    const pub = await crypto.subtle.importKey(
      "spki",
      fromB64Url(payload.signPublicKey),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    const { signature, ...unsigned } = payload;
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      pub,
      fromB64Url(signature),
      pairingSigningInput(unsigned),
    );
  } catch {
    return false;
  }
}

function envelopeSigningInput(e: Omit<SealedRelayEnvelope, "signature">): Uint8Array<ArrayBuffer> {
  return encoder.encode(
    JSON.stringify([
      e.version,
      e.senderDeviceId,
      e.recipientDeviceId,
      e.ephemeralPublicKey,
      e.nonce,
      e.ciphertext,
    ]),
  ) as Uint8Array<ArrayBuffer>;
}

async function deriveAesKey(sharedBits: ArrayBuffer): Promise<WebCryptoKey> {
  const baseKey = await crypto.subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: ENVELOPE_INFO,
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function sealRelayEnvelope(
  sender: DeviceIdentity,
  recipientDeviceId: string,
  recipientBoxPublicKey: string,
  plaintext: Uint8Array<ArrayBuffer>,
): Promise<SealedRelayEnvelope> {
  const eph = (await crypto.subtle.generateKey({ name: "X25519" }, true, [
    "deriveBits",
  ])) as unknown as WebCryptoKeyPair;
  const recipPub = await crypto.subtle.importKey(
    "spki",
    fromB64Url(recipientBoxPublicKey),
    { name: "X25519" },
    false,
    [],
  );
  const shared = await crypto.subtle.deriveBits(
    { name: "X25519", public: recipPub },
    eph.privateKey,
    256,
  );
  const aesKey = await deriveAesKey(shared);
  const nonce = new Uint8Array(12);
  crypto.getRandomValues(nonce);
  const aad = encoder.encode(`${sender.deviceId}:${recipientDeviceId}`);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: aad },
      aesKey,
      plaintext,
    ),
  );
  const unsigned: Omit<SealedRelayEnvelope, "signature"> = {
    version: 1,
    senderDeviceId: sender.deviceId,
    recipientDeviceId,
    ephemeralPublicKey: toB64Url(
      new Uint8Array(await crypto.subtle.exportKey("spki", eph.publicKey)),
    ),
    nonce: toB64Url(nonce),
    ciphertext: toB64Url(ct),
  };
  const signPriv = await crypto.subtle.importKey(
    "pkcs8",
    fromB64Url(sender.signPrivateKey),
    { name: "Ed25519" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: "Ed25519" }, signPriv, envelopeSigningInput(unsigned)),
  );
  return { ...unsigned, signature: toB64Url(sig) };
}

export async function openRelayEnvelope(
  recipient: DeviceIdentity,
  senderSignPublicKey: string,
  envelope: SealedRelayEnvelope,
): Promise<Uint8Array> {
  if (envelope.version !== 1 || envelope.recipientDeviceId !== recipient.deviceId) {
    throw new Error("invalid relay envelope recipient or version");
  }
  const signPub = await crypto.subtle.importKey(
    "spki",
    fromB64Url(senderSignPublicKey),
    { name: "Ed25519" },
    false,
    ["verify"],
  );
  const { signature, ...unsigned } = envelope;
  const ok = await crypto.subtle.verify(
    { name: "Ed25519" },
    signPub,
    fromB64Url(signature),
    envelopeSigningInput(unsigned),
  );
  if (!ok) {
    throw new Error("relay envelope signature verification failed");
  }
  const ephPub = await crypto.subtle.importKey(
    "spki",
    fromB64Url(envelope.ephemeralPublicKey),
    { name: "X25519" },
    false,
    [],
  );
  const recipPriv = await crypto.subtle.importKey(
    "pkcs8",
    fromB64Url(recipient.boxPrivateKey),
    { name: "X25519" },
    false,
    ["deriveBits"],
  );
  const shared = await crypto.subtle.deriveBits({ name: "X25519", public: ephPub }, recipPriv, 256);
  const aesKey = await deriveAesKey(shared);
  const aad = encoder.encode(`${envelope.senderDeviceId}:${envelope.recipientDeviceId}`);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromB64Url(envelope.nonce), additionalData: aad },
    aesKey,
    fromB64Url(envelope.ciphertext),
  );
  return new Uint8Array(plain);
}
