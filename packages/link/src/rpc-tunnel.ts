import { z } from "zod";
import { fromBase64, toBase64 } from "./crypto.js";
import { decodeMuxFrame, encodeMuxFrame, LinkChannel, MuxFlags } from "./mux.js";
import type { NoiseSession } from "./noise.js";

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

export const TunnelHttpRequestSchema = z.object({
  kind: z.literal("http.request"),
  requestId: z.string().min(1),
  method: z.string().min(1),
  path: z.string().min(1),
  headers: z.record(z.string(), z.string()),
  bodyBase64: z.string().optional(),
});
export type TunnelHttpRequest = z.infer<typeof TunnelHttpRequestSchema>;

export const TunnelHttpResponseSchema = z.object({
  kind: z.literal("http.response"),
  requestId: z.string().min(1),
  status: z.number().int().min(100).max(599),
  headers: z.record(z.string(), z.string()),
  bodyBase64: z.string(),
});
export type TunnelHttpResponse = z.infer<typeof TunnelHttpResponseSchema>;

export interface EncryptedTransportEndpoint {
  sendCiphertext(ciphertext: Uint8Array): Promise<void>;
  receiveCiphertext(): Promise<Uint8Array>;
}

/**
 * Wraps an active NoiseSession + ciphertext transport as a standard Web Fetch implementation,
 * allowing @kipivo/client or CLI (--host) to invoke Core oRPC endpoints over encrypted ch=0 CONTROL frames.
 */
export function createEncryptedLinkFetch(options: {
  session: NoiseSession;
  transport: EncryptedTransportEndpoint;
}): typeof fetch {
  const { session, transport } = options;
  let seq = 1;
  let streamId = 1;
  let pendingQueue = Promise.resolve();

  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    const headers: Record<string, string> = {};
    req.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    const bodyBytes =
      req.method === "GET" || req.method === "HEAD"
        ? undefined
        : new Uint8Array(await req.arrayBuffer());

    const currentStream = streamId++;
    const currentSeq = seq++;
    const requestPayload: TunnelHttpRequest = {
      kind: "http.request",
      requestId: `req_${currentStream}`,
      method: req.method,
      path: `${url.pathname}${url.search}`,
      headers,
      ...(bodyBytes && bodyBytes.byteLength > 0 ? { bodyBase64: toBase64(bodyBytes) } : {}),
    };

    const run = async (): Promise<Response> => {
      const muxBytes = encodeMuxFrame({
        channel: LinkChannel.CONTROL,
        flags: MuxFlags.FIN,
        streamId: currentStream,
        seq: currentSeq,
        payload: TEXT_ENCODER.encode(JSON.stringify(requestPayload)),
      });
      const encrypted = await session.encrypt(muxBytes);
      await transport.sendCiphertext(encrypted);

      const replyCiphertext = await transport.receiveCiphertext();
      const decryptedMux = decodeMuxFrame(await session.decrypt(replyCiphertext));
      if (decryptedMux.channel !== LinkChannel.CONTROL) {
        throw new Error(`Unexpected mux channel on RPC response: ${decryptedMux.channel}`);
      }
      const responsePayload = TunnelHttpResponseSchema.parse(
        JSON.parse(TEXT_DECODER.decode(decryptedMux.payload)),
      );
      if (responsePayload.requestId !== requestPayload.requestId) {
        throw new Error(
          `Mismatched tunnel response id: expected ${requestPayload.requestId}, got ${responsePayload.requestId}`,
        );
      }
      const resBody = fromBase64(responsePayload.bodyBase64);
      const copy = new Uint8Array(resBody.byteLength);
      copy.set(resBody);
      return new Response(copy, {
        status: responsePayload.status,
        headers: responsePayload.headers,
      });
    };

    const resultPromise = pendingQueue.then(run, run);
    pendingQueue = resultPromise.then(
      () => undefined,
      () => undefined,
    );
    return resultPromise;
  }) as typeof fetch;
}

/**
 * Host-side handler: decrypts an incoming ch=0 CONTROL mux frame, dispatches the inner HTTP request
 * to a local fetch/handler (e.g., Core Daemon oRPC handler), and returns the encrypted response frame.
 */
export async function handleEncryptedRpcCiphertext(options: {
  session: NoiseSession;
  ciphertext: Uint8Array;
  dispatchLocalRequest: (req: Request) => Promise<Response>;
}): Promise<Uint8Array> {
  const { session, ciphertext, dispatchLocalRequest } = options;
  const decrypted = await session.decrypt(ciphertext);
  const frame = decodeMuxFrame(decrypted);
  if (frame.channel !== LinkChannel.CONTROL) {
    throw new Error(`Expected ch=0 CONTROL frame, got channel ${frame.channel}`);
  }

  const reqPayload = TunnelHttpRequestSchema.parse(JSON.parse(TEXT_DECODER.decode(frame.payload)));
  const bodyBytes = reqPayload.bodyBase64 ? fromBase64(reqPayload.bodyBase64) : undefined;
  const bodyCopy = bodyBytes
    ? (() => {
        const c = new Uint8Array(bodyBytes.byteLength);
        c.set(bodyBytes);
        return c;
      })()
    : undefined;

  const localReq = new Request(`http://kipivo.local${reqPayload.path}`, {
    method: reqPayload.method,
    headers: reqPayload.headers,
    ...(bodyCopy ? { body: bodyCopy } : {}),
  });

  const localRes = await dispatchLocalRequest(localReq);
  const resHeaders: Record<string, string> = {};
  localRes.headers.forEach((value, key) => {
    resHeaders[key.toLowerCase()] = value;
  });
  const resBytes = new Uint8Array(await localRes.arrayBuffer());

  const resPayload: TunnelHttpResponse = {
    kind: "http.response",
    requestId: reqPayload.requestId,
    status: localRes.status,
    headers: resHeaders,
    bodyBase64: toBase64(resBytes),
  };

  const replyMux = encodeMuxFrame({
    channel: LinkChannel.CONTROL,
    flags: MuxFlags.FIN,
    streamId: frame.streamId,
    seq: frame.seq,
    payload: TEXT_ENCODER.encode(JSON.stringify(resPayload)),
  });

  return session.encrypt(replyMux);
}
