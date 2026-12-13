// Both MCP and public GitHub endpoints return untrusted data. Bound the decoded body,
// including chunked responses without a content-length.
export async function readBotResponse(res: Response, limit: number) {
  const reader = res.body?.getReader();
  if (!reader) throw new Error("EMPTY_BODY");
  let size = 0;
  const parts: Uint8Array[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(parts, size).toString("utf8");
      size += value.byteLength;
      if (size > limit) throw new Error("BODY_TOO_LARGE");
      parts.push(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}
