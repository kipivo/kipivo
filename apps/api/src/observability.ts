import { AsyncLocalStorage } from "node:async_hooks";

export type LogRecord = Record<string, string | number | null>;
export type LogSink = (record: LogRecord) => void;
type Scope = {
  request_id: string;
  workspace_id: string | null;
  run_id: string | null;
  sink: LogSink;
};

const request = new AsyncLocalStorage<Scope>();
const jsonSink: LogSink = (record) => console.log(JSON.stringify(record));

export function log(level: "info" | "warn" | "error", event: string, fields: LogRecord = {}) {
  const scope = request.getStore();
  (scope?.sink ?? jsonSink)({
    timestamp: new Date().toISOString(),
    level,
    event,
    request_id: scope?.request_id ?? null,
    workspace_id: scope?.workspace_id ?? null,
    run_id: scope?.run_id ?? null,
    ...fields,
  });
}

export function logScope(workspaceId: string, runId?: string) {
  const scope = request.getStore();
  if (scope) {
    scope.workspace_id = workspaceId;
    if (runId) scope.run_id = runId;
  }
}

export function audit(event: string, fields: LogRecord) {
  log("info", event, { ...fields, category: "security_audit" });
}

export function observeRequest(
  sink: LogSink | undefined,
  handle: () => Promise<Response | undefined>,
) {
  const requestId = Bun.randomUUIDv7();
  const scope = { request_id: requestId, workspace_id: null, run_id: null, sink: sink ?? jsonSink };
  const start = performance.now();
  return request.run(scope, async () => {
    const response = await handle();
    const status = response?.status ?? 101;
    log(status >= 500 ? "error" : "info", "http_request", {
      status,
      duration_ms: Math.round(performance.now() - start),
    });
    if (!response) return;
    const headers = new Headers(response.headers);
    headers.set("X-Request-Id", requestId);
    return new Response(response.body, { status, statusText: response.statusText, headers });
  });
}
