import {
  type CipherState,
  computePublicKeyFingerprint,
  computeSasCode,
  concatBytes,
  generateStaticKeyPair,
  importX25519PublicKey,
  type StaticKeyPair,
  SymmetricState,
  toBase64,
  x25519Dh,
} from "./crypto.js";

const NOISE_XX_PROTOCOL = "Noise_XX_25519_AESGCM_SHA256";
const NOISE_IK_PROTOCOL = "Noise_IK_25519_AESGCM_SHA256";
const PROLOGUE = new TextEncoder().encode("kipivo-link-v1");
const EMPTY_BYTES = new Uint8Array(0);
const AEAD_TAG_BYTES = 16;

export interface HandshakeCompleted {
  session: NoiseSession;
  remoteStaticPublicKeyRaw: Uint8Array;
  remoteStaticPublicKeyBase64: string;
  remoteFingerprint: string;
  handshakeHash: Uint8Array;
  sasCode: string;
  remotePayload: Uint8Array;
}

export class NoiseSession {
  readonly #send: CipherState;
  readonly #recv: CipherState;
  readonly #handshakeHash: Uint8Array;
  readonly #remoteFingerprint: string;
  #closed = false;

  constructor(options: {
    send: CipherState;
    recv: CipherState;
    handshakeHash: Uint8Array;
    remoteFingerprint: string;
  }) {
    this.#send = options.send;
    this.#recv = options.recv;
    this.#handshakeHash = options.handshakeHash;
    this.#remoteFingerprint = options.remoteFingerprint;
  }

  get handshakeHash(): Uint8Array {
    return new Uint8Array(this.#handshakeHash);
  }

  get remoteFingerprint(): string {
    return this.#remoteFingerprint;
  }

  get closed(): boolean {
    return this.#closed;
  }

  get sendNonce(): bigint {
    return this.#send.nonce;
  }

  get recvNonce(): bigint {
    return this.#recv.nonce;
  }

  close(): void {
    this.#closed = true;
  }

  async encrypt(plaintext: Uint8Array, ad: Uint8Array = EMPTY_BYTES): Promise<Uint8Array> {
    if (this.#closed) {
      throw new Error("NoiseSession is closed");
    }
    return this.#send.encryptWithAd(ad, plaintext);
  }

  async decrypt(ciphertext: Uint8Array, ad: Uint8Array = EMPTY_BYTES): Promise<Uint8Array> {
    if (this.#closed) {
      throw new Error("NoiseSession is closed");
    }
    return this.#recv.decryptWithAd(ad, ciphertext);
  }

  async rekeySend(): Promise<void> {
    if (this.#closed) throw new Error("NoiseSession is closed");
    await this.#send.rekey();
  }

  async rekeyRecv(): Promise<void> {
    if (this.#closed) throw new Error("NoiseSession is closed");
    await this.#recv.rekey();
  }
}

// --- Noise XX: Mutual Authentication Pairing Handshake ---
// -> e
// <- e, ee, s, es
// -> s, se

export class NoiseXXInitiator {
  readonly #localStatic: StaticKeyPair;
  readonly #state = new SymmetricState();
  #ephemeral: StaticKeyPair | null = null;
  #remoteEphemeral: CryptoKey | null = null;
  #remoteStaticRaw: Uint8Array | null = null;
  #initialized = false;

  constructor(localStatic: StaticKeyPair) {
    this.#localStatic = localStatic;
  }

  async writeMessage1(payload: Uint8Array = EMPTY_BYTES): Promise<Uint8Array> {
    if (this.#initialized) throw new Error("Noise XX message 1 already written");
    this.#initialized = true;
    await this.#state.initialize(NOISE_XX_PROTOCOL);
    await this.#state.mixHash(PROLOGUE);

    this.#ephemeral = await generateStaticKeyPair();
    await this.#state.mixHash(this.#ephemeral.publicKeyRaw);
    const encPayload = await this.#state.encryptAndHash(payload);
    return concatBytes(this.#ephemeral.publicKeyRaw, encPayload);
  }

  async readMessage2(message: Uint8Array): Promise<Uint8Array> {
    if (!this.#ephemeral) throw new Error("Noise XX message 1 not written");
    if (message.byteLength < 32 + 32 + AEAD_TAG_BYTES) {
      throw new Error("Noise XX message 2 too short");
    }

    const reRaw = message.slice(0, 32);
    const reKey = await importX25519PublicKey(reRaw);
    this.#remoteEphemeral = reKey;
    await this.#state.mixHash(reRaw);
    await this.#state.mixKey(await x25519Dh(this.#ephemeral.privateKey, reKey));

    const encRs = message.slice(32, 32 + 32 + AEAD_TAG_BYTES);
    const rsRaw = await this.#state.decryptAndHash(encRs);
    this.#remoteStaticRaw = rsRaw;
    const rsKey = await importX25519PublicKey(rsRaw);
    await this.#state.mixKey(await x25519Dh(this.#ephemeral.privateKey, rsKey));

    const encPayload = message.slice(32 + 32 + AEAD_TAG_BYTES);
    return this.#state.decryptAndHash(encPayload);
  }

  async writeMessage3(
    payload: Uint8Array = EMPTY_BYTES,
  ): Promise<{ message: Uint8Array; completed: HandshakeCompleted }> {
    if (!this.#remoteEphemeral || !this.#remoteStaticRaw) {
      throw new Error("Noise XX message 2 not processed");
    }

    const encS = await this.#state.encryptAndHash(this.#localStatic.publicKeyRaw);
    await this.#state.mixKey(await x25519Dh(this.#localStatic.privateKey, this.#remoteEphemeral));
    const encPayload = await this.#state.encryptAndHash(payload);

    const { c1, c2, handshakeHash } = await this.#state.split();
    const remoteFingerprint = await computePublicKeyFingerprint(this.#remoteStaticRaw);
    const session = new NoiseSession({
      send: c1,
      recv: c2,
      handshakeHash,
      remoteFingerprint,
    });

    return {
      message: concatBytes(encS, encPayload),
      completed: {
        session,
        remoteStaticPublicKeyRaw: this.#remoteStaticRaw,
        remoteStaticPublicKeyBase64: toBase64(this.#remoteStaticRaw),
        remoteFingerprint,
        handshakeHash,
        sasCode: computeSasCode(handshakeHash),
        remotePayload: EMPTY_BYTES,
      },
    };
  }
}

export class NoiseXXResponder {
  readonly #localStatic: StaticKeyPair;
  readonly #state = new SymmetricState();
  #ephemeral: StaticKeyPair | null = null;
  #remoteEphemeral: CryptoKey | null = null;
  #initialized = false;

  constructor(localStatic: StaticKeyPair) {
    this.#localStatic = localStatic;
  }

  async readMessage1(message: Uint8Array): Promise<Uint8Array> {
    if (this.#initialized) throw new Error("Noise XX message 1 already processed");
    if (message.byteLength < 32) throw new Error("Noise XX message 1 too short");
    this.#initialized = true;

    await this.#state.initialize(NOISE_XX_PROTOCOL);
    await this.#state.mixHash(PROLOGUE);

    const reRaw = message.slice(0, 32);
    this.#remoteEphemeral = await importX25519PublicKey(reRaw);
    await this.#state.mixHash(reRaw);
    return this.#state.decryptAndHash(message.slice(32));
  }

  async writeMessage2(payload: Uint8Array = EMPTY_BYTES): Promise<Uint8Array> {
    if (!this.#remoteEphemeral) throw new Error("Noise XX message 1 not processed");
    this.#ephemeral = await generateStaticKeyPair();
    await this.#state.mixHash(this.#ephemeral.publicKeyRaw);
    await this.#state.mixKey(await x25519Dh(this.#ephemeral.privateKey, this.#remoteEphemeral));

    const encS = await this.#state.encryptAndHash(this.#localStatic.publicKeyRaw);
    await this.#state.mixKey(await x25519Dh(this.#localStatic.privateKey, this.#remoteEphemeral));
    const encPayload = await this.#state.encryptAndHash(payload);

    return concatBytes(this.#ephemeral.publicKeyRaw, encS, encPayload);
  }

  async readMessage3(message: Uint8Array): Promise<HandshakeCompleted> {
    if (!this.#ephemeral) throw new Error("Noise XX message 2 not written");
    if (message.byteLength < 32 + AEAD_TAG_BYTES) {
      throw new Error("Noise XX message 3 too short");
    }

    const encRs = message.slice(0, 32 + AEAD_TAG_BYTES);
    const rsRaw = await this.#state.decryptAndHash(encRs);
    const rsKey = await importX25519PublicKey(rsRaw);
    await this.#state.mixKey(await x25519Dh(this.#ephemeral.privateKey, rsKey));

    const remotePayload = await this.#state.decryptAndHash(message.slice(32 + AEAD_TAG_BYTES));
    const { c1, c2, handshakeHash } = await this.#state.split();
    const remoteFingerprint = await computePublicKeyFingerprint(rsRaw);
    const session = new NoiseSession({
      send: c2,
      recv: c1,
      handshakeHash,
      remoteFingerprint,
    });

    return {
      session,
      remoteStaticPublicKeyRaw: rsRaw,
      remoteStaticPublicKeyBase64: toBase64(rsRaw),
      remoteFingerprint,
      handshakeHash,
      sasCode: computeSasCode(handshakeHash),
      remotePayload,
    };
  }
}

// --- Noise IK: 1-RTT Authenticated Reconnect Handshake ---
// <- s (pre-message: Responder static public key pinned during pairing)
// -> e, es, s, ss
// <- e, ee, se

export class NoiseIKInitiator {
  readonly #localStatic: StaticKeyPair;
  readonly #remoteStaticRaw: Uint8Array;
  readonly #state = new SymmetricState();
  #ephemeral: StaticKeyPair | null = null;

  constructor(localStatic: StaticKeyPair, remoteStaticRaw: Uint8Array) {
    this.#localStatic = localStatic;
    this.#remoteStaticRaw = new Uint8Array(remoteStaticRaw);
  }

  async writeMessage1(payload: Uint8Array = EMPTY_BYTES): Promise<Uint8Array> {
    await this.#state.initialize(NOISE_IK_PROTOCOL);
    await this.#state.mixHash(PROLOGUE);
    await this.#state.mixHash(this.#remoteStaticRaw);

    const rsKey = await importX25519PublicKey(this.#remoteStaticRaw);
    this.#ephemeral = await generateStaticKeyPair();
    await this.#state.mixHash(this.#ephemeral.publicKeyRaw);
    await this.#state.mixKey(await x25519Dh(this.#ephemeral.privateKey, rsKey));

    const encS = await this.#state.encryptAndHash(this.#localStatic.publicKeyRaw);
    await this.#state.mixKey(await x25519Dh(this.#localStatic.privateKey, rsKey));

    const encPayload = await this.#state.encryptAndHash(payload);
    return concatBytes(this.#ephemeral.publicKeyRaw, encS, encPayload);
  }

  async readMessage2(message: Uint8Array): Promise<HandshakeCompleted> {
    if (!this.#ephemeral) throw new Error("Noise IK message 1 not written");
    if (message.byteLength < 32 + AEAD_TAG_BYTES) {
      throw new Error("Noise IK message 2 too short");
    }

    const reRaw = message.slice(0, 32);
    const reKey = await importX25519PublicKey(reRaw);
    await this.#state.mixHash(reRaw);
    await this.#state.mixKey(await x25519Dh(this.#ephemeral.privateKey, reKey));
    await this.#state.mixKey(await x25519Dh(this.#localStatic.privateKey, reKey));

    const remotePayload = await this.#state.decryptAndHash(message.slice(32));
    const { c1, c2, handshakeHash } = await this.#state.split();
    const remoteFingerprint = await computePublicKeyFingerprint(this.#remoteStaticRaw);
    const session = new NoiseSession({
      send: c1,
      recv: c2,
      handshakeHash,
      remoteFingerprint,
    });

    return {
      session,
      remoteStaticPublicKeyRaw: this.#remoteStaticRaw,
      remoteStaticPublicKeyBase64: toBase64(this.#remoteStaticRaw),
      remoteFingerprint,
      handshakeHash,
      sasCode: computeSasCode(handshakeHash),
      remotePayload,
    };
  }
}

export class NoiseIKResponder {
  readonly #localStatic: StaticKeyPair;
  readonly #state = new SymmetricState();
  #remoteEphemeral: CryptoKey | null = null;
  #remoteStaticRaw: Uint8Array | null = null;
  #remotePayload: Uint8Array = EMPTY_BYTES;

  constructor(localStatic: StaticKeyPair) {
    this.#localStatic = localStatic;
  }

  async readMessage1(message: Uint8Array): Promise<{
    remoteStaticPublicKeyRaw: Uint8Array;
    remoteStaticPublicKeyBase64: string;
    remoteFingerprint: string;
    remotePayload: Uint8Array;
  }> {
    if (message.byteLength < 32 + 32 + AEAD_TAG_BYTES + AEAD_TAG_BYTES) {
      throw new Error("Noise IK message 1 too short");
    }

    await this.#state.initialize(NOISE_IK_PROTOCOL);
    await this.#state.mixHash(PROLOGUE);
    await this.#state.mixHash(this.#localStatic.publicKeyRaw);

    const reRaw = message.slice(0, 32);
    this.#remoteEphemeral = await importX25519PublicKey(reRaw);
    await this.#state.mixHash(reRaw);
    await this.#state.mixKey(await x25519Dh(this.#localStatic.privateKey, this.#remoteEphemeral));

    const encRs = message.slice(32, 32 + 32 + AEAD_TAG_BYTES);
    const rsRaw = await this.#state.decryptAndHash(encRs);
    this.#remoteStaticRaw = rsRaw;
    const rsKey = await importX25519PublicKey(rsRaw);
    await this.#state.mixKey(await x25519Dh(this.#localStatic.privateKey, rsKey));

    this.#remotePayload = await this.#state.decryptAndHash(message.slice(32 + 32 + AEAD_TAG_BYTES));
    const remoteFingerprint = await computePublicKeyFingerprint(rsRaw);
    return {
      remoteStaticPublicKeyRaw: rsRaw,
      remoteStaticPublicKeyBase64: toBase64(rsRaw),
      remoteFingerprint,
      remotePayload: this.#remotePayload,
    };
  }

  async writeMessage2(
    payload: Uint8Array = EMPTY_BYTES,
  ): Promise<{ message: Uint8Array; completed: HandshakeCompleted }> {
    if (!this.#remoteEphemeral || !this.#remoteStaticRaw) {
      throw new Error("Noise IK message 1 not processed");
    }

    const ephemeral = await generateStaticKeyPair();
    await this.#state.mixHash(ephemeral.publicKeyRaw);
    await this.#state.mixKey(await x25519Dh(ephemeral.privateKey, this.#remoteEphemeral));
    const rsKey = await importX25519PublicKey(this.#remoteStaticRaw);
    await this.#state.mixKey(await x25519Dh(ephemeral.privateKey, rsKey));

    const encPayload = await this.#state.encryptAndHash(payload);
    const { c1, c2, handshakeHash } = await this.#state.split();
    const remoteFingerprint = await computePublicKeyFingerprint(this.#remoteStaticRaw);
    const session = new NoiseSession({
      send: c2,
      recv: c1,
      handshakeHash,
      remoteFingerprint,
    });

    return {
      message: concatBytes(ephemeral.publicKeyRaw, encPayload),
      completed: {
        session,
        remoteStaticPublicKeyRaw: this.#remoteStaticRaw,
        remoteStaticPublicKeyBase64: toBase64(this.#remoteStaticRaw),
        remoteFingerprint,
        handshakeHash,
        sasCode: computeSasCode(handshakeHash),
        remotePayload: this.#remotePayload,
      },
    };
  }
}
