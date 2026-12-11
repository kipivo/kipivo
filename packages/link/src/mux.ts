export const MUX_FRAME_VERSION = 1 as const;
export const MUX_HEADER_BYTES = 15 as const;

export const LinkChannel = {
  /** Highest priority: approvals, cancels, RPC control frames. */
  CONTROL: 0,
  /** Workspace event feed and status projections. */
  FEED: 1,
  /** PTY streams and live execution logs. */
  STREAM: 2,
  /** Lowest priority: chunked artifact uploads/downloads. */
  BLOB: 3,
} as const;

export type LinkChannelId = (typeof LinkChannel)[keyof typeof LinkChannel];

export const MuxFlags = {
  NONE: 0,
  FIN: 1 << 0,
  ACK: 1 << 1,
  REKEY: 1 << 2,
} as const;

export interface MuxFrame {
  version: typeof MUX_FRAME_VERSION;
  channel: LinkChannelId;
  flags: number;
  streamId: number;
  seq: number;
  payload: Uint8Array;
}

export function encodeMuxFrame(frame: Omit<MuxFrame, "version">): Uint8Array {
  const buf = new Uint8Array(MUX_HEADER_BYTES + frame.payload.byteLength);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  view.setUint8(0, MUX_FRAME_VERSION);
  view.setUint8(1, frame.channel);
  view.setUint8(2, frame.flags & 0xff);
  view.setUint32(3, frame.streamId >>> 0, false);
  view.setUint32(7, frame.seq >>> 0, false);
  view.setUint32(11, frame.payload.byteLength >>> 0, false);
  buf.set(frame.payload, MUX_HEADER_BYTES);
  return buf;
}

export function decodeMuxFrame(bytes: Uint8Array): MuxFrame {
  if (bytes.byteLength < MUX_HEADER_BYTES) {
    throw new Error(`Mux frame too short: ${bytes.byteLength} bytes`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint8(0);
  if (version !== MUX_FRAME_VERSION) {
    throw new Error(`Unsupported mux frame version: ${version}`);
  }
  const channelRaw = view.getUint8(1);
  if (channelRaw > LinkChannel.BLOB) {
    throw new Error(`Invalid mux channel: ${channelRaw}`);
  }
  const flags = view.getUint8(2);
  const streamId = view.getUint32(3, false);
  const seq = view.getUint32(7, false);
  const payloadLen = view.getUint32(11, false);
  if (bytes.byteLength !== MUX_HEADER_BYTES + payloadLen) {
    throw new Error(
      `Mux frame length mismatch: expected ${MUX_HEADER_BYTES + payloadLen}, got ${bytes.byteLength}`,
    );
  }
  return {
    version: MUX_FRAME_VERSION,
    channel: channelRaw as LinkChannelId,
    flags,
    streamId,
    seq,
    payload: bytes.slice(MUX_HEADER_BYTES),
  };
}

/**
 * Priority multiplexer ensuring ch=0 CONTROL (cancels, approvals, RPC)
 * is never head-of-line blocked by ch=2 PTY bursts or ch=3 blob chunks.
 */
export class PriorityMuxScheduler {
  readonly #queues: Record<LinkChannelId, MuxFrame[]> = {
    [LinkChannel.CONTROL]: [],
    [LinkChannel.FEED]: [],
    [LinkChannel.STREAM]: [],
    [LinkChannel.BLOB]: [],
  };
  readonly #maxPerQueue: number;

  constructor(options: { maxPerQueue?: number } = {}) {
    this.#maxPerQueue = options.maxPerQueue ?? 512;
  }

  enqueue(frame: Omit<MuxFrame, "version">): void {
    const queue = this.#queues[frame.channel];
    if (queue.length >= this.#maxPerQueue) {
      throw new Error(`PriorityMux queue overflow on channel ${frame.channel}`);
    }
    queue.push({ version: MUX_FRAME_VERSION, ...frame });
  }

  dequeueNext(): MuxFrame | null {
    const order: readonly LinkChannelId[] = [
      LinkChannel.CONTROL,
      LinkChannel.FEED,
      LinkChannel.STREAM,
      LinkChannel.BLOB,
    ];
    for (const channel of order) {
      const next = this.#queues[channel].shift();
      if (next) return next;
    }
    return null;
  }

  drain(limit = Number.POSITIVE_INFINITY): MuxFrame[] {
    const out: MuxFrame[] = [];
    while (out.length < limit) {
      const next = this.dequeueNext();
      if (!next) break;
      out.push(next);
    }
    return out;
  }

  pendingCount(channel?: LinkChannelId): number {
    if (channel !== undefined) {
      return this.#queues[channel].length;
    }
    return (
      this.#queues[LinkChannel.CONTROL].length +
      this.#queues[LinkChannel.FEED].length +
      this.#queues[LinkChannel.STREAM].length +
      this.#queues[LinkChannel.BLOB].length
    );
  }
}
