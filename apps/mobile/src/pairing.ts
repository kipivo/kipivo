import {
  createEncryptedLinkFetch,
  decodePairingUri,
  fromBase64,
  generateStaticKeyPair,
  KipivoClient,
  NoiseIKInitiator,
  NoiseXXInitiator,
  toBase64,
  type EncryptedTransportEndpoint,
  type HandshakeCompleted,
  type PairingTicketPayload,
  type StaticKeyPair,
} from "@kipivo/client";

export interface PairedHostProfile {
  hostId: string;
  hostLabel: string;
  hostStaticPublicKeyBase64: string;
  hostFingerprint: string;
  relayUrl: string;
  sasCode: string;
  pairedAt: string;
}

export interface MobileRelayExchange {
  sendPairingMessage(phase: "xx_m1" | "xx_m3", ciphertextBase64: string): Promise<string | null>;
  sendReconnectMessage(ciphertextBase64: string): Promise<string>;
}

/**
 * Parses and validates a QR / deep-link pairing URI (`kipivo://pair?ticket=...`)
 * before initiating the Noise XX handshake.
 */
export function parseMobilePairingQr(
  uri: string,
  nowMs: number = Date.now(),
): { ok: true; ticket: PairingTicketPayload } | { ok: false; reason: string } {
  try {
    const ticket = decodePairingUri(uri);
    if (Date.parse(ticket.expiresAt) < nowMs) {
      return { ok: false, reason: "Pairing ticket has expired" };
    }
    return { ok: true, ticket };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : "Invalid pairing QR code",
    };
  }
}

/**
 * Runs the 3-message Noise XX pairing handshake from Mobile to a Host daemon,
 * pinning the Host's static X25519 public key and computing the mutual 6-digit SAS code.
 */
export async function pairMobileWithHost(options: {
  ticket: PairingTicketPayload;
  deviceLabel: string;
  localKeys?: StaticKeyPair;
  exchange: MobileRelayExchange;
  nowIso?: () => string;
}): Promise<{
  profile: PairedHostProfile;
  localKeys: StaticKeyPair;
  handshake: HandshakeCompleted;
}> {
  const localKeys = options.localKeys ?? (await generateStaticKeyPair());
  const initiator = new NoiseXXInitiator(localKeys);
  const encoder = new TextEncoder();

  const m1 = await initiator.writeMessage1(encoder.encode(options.ticket.pairingCode));
  const m2Base64 = await options.exchange.sendPairingMessage("xx_m1", toBase64(m1));
  if (!m2Base64) {
    throw new Error("Host did not return Noise XX message 2");
  }
  await initiator.readMessage2(fromBase64(m2Base64));

  const { message: m3, completed } = await initiator.writeMessage3(
    encoder.encode(options.deviceLabel),
  );
  if (completed.remoteFingerprint !== options.ticket.hostFingerprint) {
    throw new Error(
      `Host fingerprint mismatch during Noise XX pairing (expected ${options.ticket.hostFingerprint}, got ${completed.remoteFingerprint})`,
    );
  }
  await options.exchange.sendPairingMessage("xx_m3", toBase64(m3));

  const profile: PairedHostProfile = {
    hostId: options.ticket.hostId,
    hostLabel: options.ticket.hostLabel,
    hostStaticPublicKeyBase64: completed.remoteStaticPublicKeyBase64,
    hostFingerprint: completed.remoteFingerprint,
    relayUrl: options.ticket.relayUrl,
    sasCode: completed.sasCode,
    pairedAt: (options.nowIso ?? (() => new Date().toISOString()))(),
  };

  return { profile, localKeys, handshake: completed };
}

/**
 * Reconnects a paired Mobile device to its Host using Noise IK (1-RTT) and returns
 * a remote KipivoClient communicating exclusively over encrypted ch=0 CONTROL frames.
 */
export async function reconnectMobileClient(options: {
  profile: PairedHostProfile;
  localKeys: StaticKeyPair;
  deviceId: string;
  exchange: MobileRelayExchange;
  transport: EncryptedTransportEndpoint;
  clientVersion?: string;
}): Promise<{ client: KipivoClient; handshake: HandshakeCompleted }> {
  const initiator = new NoiseIKInitiator(
    options.localKeys,
    fromBase64(options.profile.hostStaticPublicKeyBase64),
  );
  const m1 = await initiator.writeMessage1();
  const m2Base64 = await options.exchange.sendReconnectMessage(toBase64(m1));
  const handshake = await initiator.readMessage2(fromBase64(m2Base64));

  if (handshake.remoteFingerprint !== options.profile.hostFingerprint) {
    throw new Error("Pinned Host fingerprint mismatch on Noise IK reconnect");
  }

  const encryptedFetch = createEncryptedLinkFetch({
    session: handshake.session,
    transport: options.transport,
  });

  const client = new KipivoClient({
    fetchImpl: encryptedFetch,
    clientKind: "remote",
    clientName: "kipivo-mobile",
    clientVersion: options.clientVersion ?? "0.0.1-canary.0",
    deviceId: options.deviceId,
  });

  return { client, handshake };
}
