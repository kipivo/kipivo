import {
  generateStaticKeyPair,
  HostLinkConnector,
  RelayEnvelopeSchema,
  type RelayEnvelope,
} from "@kipivo/link";

export type MobileTicket = { uri: string; expiresAt: string };
export interface PairingOptions {
  apiBaseUrl: string;
  accessToken: string;
  signal: AbortSignal;
  onTicket: (ticket: MobileTicket) => void;
  fetchImpl?: typeof fetch;
}

async function* envelopes(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  const reader = body.getReader();
  const stop = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", stop, { once: true });
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer = (buffer + decoder.decode(value, { stream: true })).replaceAll("\r\n", "\n");
      let end;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        if (end > 400000) throw Error("Oversized relay event");
        const data = buffer
          .slice(0, end)
          .split("\n")
          .find((line) => line.startsWith("data:"));
        buffer = buffer.slice(end + 2);
        if (!data) continue;
        const event = RelayEnvelopeSchema.safeParse(JSON.parse(data.slice(5)));
        if (event.success) yield event.data;
      }
      if (buffer.length > 400000) throw Error("Oversized relay event");
    }
    signal.throwIfAborted();
    throw Error("Relay disconnected");
  } finally {
    signal.removeEventListener("abort", stop);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// This single-use verifier never forwards local RPC or persists peer credentials.
export async function verifyMobilePairing({
  apiBaseUrl,
  accessToken,
  signal,
  onTicket,
  fetchImpl = fetch,
}: PairingOptions) {
  const api = new URL(apiBaseUrl);
  if (
    !accessToken ||
    api.origin !== apiBaseUrl ||
    (api.protocol !== "https:" &&
      !(api.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(api.hostname)))
  )
    throw Error("Invalid pairing endpoint");
  signal.throwIfAborted();
  const keys = await generateStaticKeyPair();
  const relayUrl = api.origin + "/api/relay";
  const devices = api.origin + "/api/auth/devices";
  const request = async (url: string, method: string, abort: AbortSignal, body?: unknown) => {
    const response = await fetchImpl(url, {
      method,
      redirect: "error",
      headers: { authorization: "Bearer " + accessToken, "content-type": "application/json" },
      signal: abort,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw Error("Pairing request failed");
    return response;
  };
  signal.throwIfAborted();
  // Finish an in-flight registration so that even a cancelled attempt can revoke the temporary device.
  const device = (await (
    await request(devices, "POST", AbortSignal.timeout(15000), {
      label: "Kipivo Desktop",
      surface: "desktop",
      publicKeyFingerprint: keys.fingerprint,
    })
  ).json()) as { deviceId: string; publicKeyFingerprint: string };
  if (!device.deviceId || device.publicKeyFingerprint !== keys.fingerprint)
    throw Error("Unexpected device registration");
  const id = encodeURIComponent(device.deviceId);
  const controller = new AbortController();
  const session = AbortSignal.any([signal, controller.signal]);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    session.throwIfAborted();
    const host = await HostLinkConnector.create({
      hostId: device.deviceId,
      hostDeviceId: device.deviceId,
      hostLabel: "Kipivo Desktop",
      relayUrl,
      staticKeys: keys,
      dispatchLocalRequest: async () => new Response(null, { status: 403 }),
    });
    timeout = setTimeout(() => controller.abort(new Error("Relay connection timeout")), 15000);
    const { body } = await request(relayUrl + "/stream/" + id, "GET", session);
    clearTimeout(timeout);
    if (!body) throw Error("Missing relay stream");
    session.throwIfAborted();
    const { uri, ticket } = host.createPairingTicket({
      ttlSeconds: 300,
      surface: "mobile",
      scopes: [],
    });
    const deadline = Date.parse(ticket.expiresAt);
    timeout = setTimeout(
      () => controller.abort(new DOMException("Expired", "TimeoutError")),
      Math.max(0, deadline - Date.now()),
    );
    onTicket({ uri, expiresAt: ticket.expiresAt });
    let peer: RelayEnvelope | undefined;
    for await (const event of envelopes(body, session)) {
      session.throwIfAborted();
      if (Date.now() >= deadline) throw new DOMException("Expired", "TimeoutError");
      if (event.toDeviceId !== device.deviceId) continue;
      if (
        peer
          ? event.phase !== "xx_m3" ||
            event.sessionId !== peer.sessionId ||
            event.fromDeviceId !== peer.fromDeviceId
          : event.phase !== "xx_m1"
      )
        continue;
      const result = await host.handleRelayEnvelope(event);
      session.throwIfAborted();
      if (result.reply) {
        peer = event;
        await request(
          relayUrl + "/send",
          "POST",
          AbortSignal.any([session, AbortSignal.timeout(15000)]),
          result.reply,
        );
      } else if (result.sasCode && result.pairedPeer) {
        host.revokePeer(result.pairedPeer.deviceId);
        if (Date.now() >= deadline) throw new DOMException("Expired", "TimeoutError");
        return result.sasCode;
      }
    }
    throw Error("Missing pairing response");
  } finally {
    clearTimeout(timeout);
    controller.abort();
    await request(devices + "/" + id, "DELETE", AbortSignal.timeout(15000));
  }
}
