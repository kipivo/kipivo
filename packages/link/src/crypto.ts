const TEXT_ENCODER = new TextEncoder();

export interface StaticKeyPair {
  publicKeyRaw: Uint8Array;
  publicKeyBase64: string;
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  fingerprint: string;
}

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function concatBytes(...chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

export function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function fromBase64(encoded: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(encoded, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const binary = atob(encoded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function toHex(bytes: Uint8Array): string {
  let hex = "";
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, "0");
  }
  return hex;
}

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(data));
  return new Uint8Array(digest);
}

export async function computePublicKeyFingerprint(publicKeyRaw: Uint8Array): Promise<string> {
  const digest = await sha256(publicKeyRaw);
  return `SHA256:${toHex(digest).slice(0, 32)}`;
}

const SAS_WORDS = [
  "amber",
  "cedar",
  "cobalt",
  "delta",
  "ember",
  "falcon",
  "granite",
  "harbor",
  "indigo",
  "jasper",
  "kestrel",
  "linden",
  "meadow",
  "nebula",
  "obsidian",
  "quartz",
  "river",
  "saffron",
  "timber",
  "velvet",
  "willow",
  "zephyr",
  "anchor",
  "beacon",
  "canyon",
  "drift",
  "fjord",
  "glacier",
  "horizon",
  "island",
  "lotus",
  "summit",
] as const;

export function computeSasCode(handshakeHash: Uint8Array): string {
  const view = new DataView(
    handshakeHash.buffer,
    handshakeHash.byteOffset,
    handshakeHash.byteLength,
  );
  const numeric = (view.getUint32(0, false) % 1_000_000).toString().padStart(6, "0");
  const w1 = SAS_WORDS[(handshakeHash[4] ?? 0) % SAS_WORDS.length]!;
  const w2 = SAS_WORDS[(handshakeHash[5] ?? 0) % SAS_WORDS.length]!;
  return `${numeric}-${w1}-${w2}`;
}

export async function generateStaticKeyPair(): Promise<StaticKeyPair> {
  const pair = (await crypto.subtle.generateKey({ name: "X25519" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const rawBuf = await crypto.subtle.exportKey("raw", pair.publicKey);
  const publicKeyRaw = new Uint8Array(rawBuf);
  const fingerprint = await computePublicKeyFingerprint(publicKeyRaw);
  return {
    publicKeyRaw,
    publicKeyBase64: toBase64(publicKeyRaw),
    privateKey: pair.privateKey,
    publicKey: pair.publicKey,
    fingerprint,
  };
}

export async function importX25519PublicKey(publicKeyRaw: Uint8Array): Promise<CryptoKey> {
  if (publicKeyRaw.byteLength !== 32) {
    throw new Error(`Invalid X25519 public key length: ${publicKeyRaw.byteLength}`);
  }
  return crypto.subtle.importKey("raw", toArrayBuffer(publicKeyRaw), { name: "X25519" }, true, []);
}

export async function x25519Dh(
  localPrivateKey: CryptoKey,
  remotePublicKey: CryptoKey,
): Promise<Uint8Array> {
  const bits = await crypto.subtle.deriveBits(
    { name: "X25519", public: remotePublicKey },
    localPrivateKey,
    256,
  );
  return new Uint8Array(bits);
}

export async function hkdf2(
  chainingKey: Uint8Array,
  inputKeyMaterial: Uint8Array,
): Promise<[Uint8Array, Uint8Array]> {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(inputKeyMaterial),
    { name: "HKDF" },
    false,
    ["deriveBits"],
  );
  const derived = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: toArrayBuffer(chainingKey),
        info: new ArrayBuffer(0),
      },
      baseKey,
      512,
    ),
  );
  return [derived.slice(0, 32), derived.slice(32, 64)];
}

function buildNoiseNonce(counter: bigint): Uint8Array {
  const nonce = new Uint8Array(12);
  const view = new DataView(nonce.buffer);
  view.setUint32(0, 0, false);
  view.setBigUint64(4, counter, true);
  return nonce;
}

const MAX_NONCE = 0xffff_ffff_ffff_fffen;
const REKEY_NONCE = 0xffff_ffff_ffff_ffffn;
const ZERO_32 = new Uint8Array(32);

export class CipherState {
  #key: CryptoKey | null = null;
  #rawKey: Uint8Array | null = null;
  #nonce = 0n;

  get hasKey(): boolean {
    return this.#key !== null;
  }

  get nonce(): bigint {
    return this.#nonce;
  }

  async initializeKey(keyBytes: Uint8Array | null): Promise<void> {
    if (!keyBytes) {
      this.#key = null;
      this.#rawKey = null;
      this.#nonce = 0n;
      return;
    }
    if (keyBytes.byteLength !== 32) {
      throw new Error(`Invalid AES-256-GCM key length: ${keyBytes.byteLength}`);
    }
    this.#rawKey = new Uint8Array(keyBytes);
    this.#key = await crypto.subtle.importKey(
      "raw",
      toArrayBuffer(keyBytes),
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"],
    );
    this.#nonce = 0n;
  }

  async encryptWithAd(ad: Uint8Array, plaintext: Uint8Array): Promise<Uint8Array> {
    if (!this.#key) {
      return new Uint8Array(plaintext);
    }
    if (this.#nonce > MAX_NONCE) {
      throw new Error("Noise cipher nonce exhausted; rekey required");
    }
    const nonce = buildNoiseNonce(this.#nonce);
    this.#nonce += 1n;
    const encrypted = await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(nonce),
        additionalData: toArrayBuffer(ad),
        tagLength: 128,
      },
      this.#key,
      toArrayBuffer(plaintext),
    );
    return new Uint8Array(encrypted);
  }

  async decryptWithAd(ad: Uint8Array, ciphertext: Uint8Array): Promise<Uint8Array> {
    if (!this.#key) {
      return new Uint8Array(ciphertext);
    }
    if (this.#nonce > MAX_NONCE) {
      throw new Error("Noise cipher nonce exhausted; rekey required");
    }
    const nonce = buildNoiseNonce(this.#nonce);
    const decrypted = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(nonce),
        additionalData: toArrayBuffer(ad),
        tagLength: 128,
      },
      this.#key,
      toArrayBuffer(ciphertext),
    );
    this.#nonce += 1n;
    return new Uint8Array(decrypted);
  }

  async rekey(): Promise<void> {
    if (!this.#key || !this.#rawKey) {
      throw new Error("Cannot rekey uninitialized CipherState");
    }
    const encrypted = new Uint8Array(
      await crypto.subtle.encrypt(
        {
          name: "AES-GCM",
          iv: toArrayBuffer(buildNoiseNonce(REKEY_NONCE)),
          additionalData: new ArrayBuffer(0),
          tagLength: 128,
        },
        this.#key,
        toArrayBuffer(ZERO_32),
      ),
    );
    await this.initializeKey(encrypted.slice(0, 32));
  }
}

export class SymmetricState {
  readonly cipher = new CipherState();
  #ck: Uint8Array = new Uint8Array(32);
  #h: Uint8Array = new Uint8Array(32);

  get handshakeHash(): Uint8Array {
    return new Uint8Array(this.#h);
  }

  async initialize(protocolName: string): Promise<void> {
    const nameBytes = TEXT_ENCODER.encode(protocolName);
    if (nameBytes.byteLength <= 32) {
      this.#h = new Uint8Array(32);
      this.#h.set(nameBytes);
    } else {
      this.#h = await sha256(nameBytes);
    }
    this.#ck = new Uint8Array(this.#h);
    await this.cipher.initializeKey(null);
  }

  async mixHash(data: Uint8Array): Promise<void> {
    this.#h = await sha256(concatBytes(this.#h, data));
  }

  async mixKey(inputKeyMaterial: Uint8Array): Promise<void> {
    const [nextCk, tempK] = await hkdf2(this.#ck, inputKeyMaterial);
    this.#ck = nextCk;
    await this.cipher.initializeKey(tempK);
  }

  async encryptAndHash(plaintext: Uint8Array): Promise<Uint8Array> {
    const ciphertext = await this.cipher.encryptWithAd(this.#h, plaintext);
    await this.mixHash(ciphertext);
    return ciphertext;
  }

  async decryptAndHash(ciphertext: Uint8Array): Promise<Uint8Array> {
    const plaintext = await this.cipher.decryptWithAd(this.#h, ciphertext);
    await this.mixHash(ciphertext);
    return plaintext;
  }

  async split(): Promise<{ c1: CipherState; c2: CipherState; handshakeHash: Uint8Array }> {
    const [k1, k2] = await hkdf2(this.#ck, new Uint8Array(0));
    const c1 = new CipherState();
    const c2 = new CipherState();
    await c1.initializeKey(k1);
    await c2.initializeKey(k2);
    return { c1, c2, handshakeHash: this.handshakeHash };
  }
}
