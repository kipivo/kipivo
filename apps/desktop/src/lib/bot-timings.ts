// Client-observed sends, including transport and any provider retry. Keep
// diagnostics separate from metered provider calls and never save message text.
export type ReplySample = {
  requestId: string;
  model: string;
  firstMs?: number;
  totalMs: number;
  switched: boolean;
  failed: boolean;
};

const key = (userKey: string, botId: string) => userKey + "." + botId + ".response-times";
const limit = 100;
const duration = (ms: number) => Number.isFinite(ms) && ms >= 0;

export function replySamples(userKey: string, botId: string): ReplySample[] {
  try {
    const rows = JSON.parse(localStorage.getItem(key(userKey, botId)) ?? "[]");
    if (!Array.isArray(rows)) return [];
    return rows
      .slice(-limit)
      .filter(
        (s) =>
          s &&
          typeof s.requestId === "string" &&
          typeof s.model === "string" &&
          typeof s.switched === "boolean" &&
          typeof s.failed === "boolean" &&
          duration(s.totalMs) &&
          (s.failed || (duration(s.firstMs) && s.firstMs <= s.totalMs)),
      );
  } catch {
    return [];
  }
}

export function startReplyTimer(
  userKey: string,
  botId: string,
  requestId: string,
  primary: string,
  fallback?: string,
) {
  const start = performance.now();
  const elapsed = () => Math.max(0, Math.round(performance.now() - start));
  let firstMs: number | undefined;
  function record(failed: boolean, answeredBy?: string) {
    const totalMs = elapsed();
    const row: ReplySample = {
      requestId,
      model: answeredBy ?? primary,
      totalMs,
      firstMs: failed ? undefined : (firstMs ?? totalMs),
      switched: !!fallback && answeredBy === fallback,
      failed,
    };
    try {
      const rows = replySamples(userKey, botId);
      // A replay of a committed request is a cache hit, not another model response.
      if (rows.some((s) => s.requestId === requestId && !s.failed)) return;
      localStorage.setItem(key(userKey, botId), JSON.stringify([...rows, row].slice(-limit)));
    } catch {
      // Private or full storage must not affect delivery.
    }
    return row;
  }
  return {
    onFirst() {
      firstMs ??= elapsed();
    },
    success: (answeredBy?: string) => record(false, answeredBy),
    failure(error: unknown) {
      if (
        error instanceof Error &&
        /^BOT_MODEL_(BUSY|TIMEOUT|AUTH|QUOTA|FAILED)$/.test(error.message)
      )
        record(true, fallback ? primary + " → " + fallback : primary);
    },
  };
}

export function summarizeReplies(rows: ReplySample[]) {
  const groups = new Map<string, ReplySample[]>();
  for (const row of rows) {
    const group = groups.get(row.model) ?? [];
    group.push(row);
    groups.set(row.model, group);
  }
  function median(values: number[]) {
    if (!values.length) return;
    values.sort((a, b) => a - b);
    return (
      (values[Math.floor((values.length - 1) / 2)]! + values[Math.floor(values.length / 2)]!) / 2
    );
  }
  return [...groups].map(([model, group]) => {
    const ok = group.filter((s) => !s.failed);
    return {
      model,
      count: ok.length,
      failures: group.length - ok.length,
      first: median(ok.map((s) => s.firstMs!)),
      total: median(ok.map((s) => s.totalMs)),
    };
  });
}
