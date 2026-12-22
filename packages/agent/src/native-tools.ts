// Reserved for the desktop runner and its process owner. Only regular JSON lines
// cross the WebView boundary. The host never parses model or tool JSON.
const prefix = "\x1e";

type Result = { text: string; truncated: boolean };
type Call = { operation: "search" | "browser" | "close"; option: string; input: string };

export function nativeTools(send: (frame: string) => void) {
  let sequence = 0;
  let disconnected = false;
  let pending: { id: number; resolve: (result: Result) => void; reject: () => void } | undefined;
  let host: string | undefined;

  async function request({ operation, option, input }: Call, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (disconnected || pending || ["\r", "\n", "\0", prefix].some((c) => input.includes(c)))
      throw new Error("Invalid tool request");
    const id = ++sequence;
    const { promise, resolve, reject } = Promise.withResolvers<Result>();
    pending = { id, resolve, reject: () => reject(new Error("Native tool unavailable")) };
    const cancel = () => send(prefix + id + "\tcancel");
    try {
      signal?.addEventListener("abort", cancel, { once: true });
      send([prefix + id, operation, option, input].join("\t"));
      const result = await promise;
      signal?.throwIfAborted();
      return result;
    } finally {
      signal?.removeEventListener("abort", cancel);
      pending = undefined;
    }
  }

  async function close() {
    if (!host) return;
    host = undefined;
    await request({ operation: "close", option: "", input: "" });
  }

  return {
    receive(line: string) {
      if (!line.startsWith(prefix)) return false;
      const [id, status, text] = line.slice(1).split("\t", 3);
      if (!pending || id !== String(pending.id)) throw new Error("Unexpected tool reply");
      if (text !== undefined && (status === "ok" || status === "truncated"))
        pending.resolve({ text: text.replaceAll(prefix, "\n"), truncated: status === "truncated" });
      else pending.reject();
      return true;
    },
    disconnect() {
      disconnected = true;
      host = undefined;
      pending?.reject();
    },
    search(pattern: string, mode: string, signal?: AbortSignal) {
      return request({ operation: "search", option: mode, input: pattern }, signal);
    },
    async browser(input: { domain?: string; commands: string[][] }, signal?: AbortSignal) {
      signal?.throwIfAborted();
      if (disconnected || pending) throw new Error("Browser unavailable");
      if (input.domain) host = input.domain;
      if (!host) throw new Error("Open a page first");
      const reply = await request(
        { operation: "browser", option: host, input: JSON.stringify(input.commands) },
        signal,
      );
      return reply.text;
    },
    close,
  };
}

export type NativeTools = ReturnType<typeof nativeTools>;
