import { createLogger, initLogger } from "evlog";
import { AsyncLocalStorage } from "node:async_hooks";

export type LogRecord = Record<string, string | number | null>;
export type LogSink = (record: LogRecord) => void;
type Scope = {
  request_id: string;
  trace_id: string;
  route: string;
  error_code: string | null;
  workspace_id: string | null;
  run_id: string | null;
  sink: LogSink;
};

const request = new AsyncLocalStorage<Scope>();
initLogger({ pretty: false, redact: true, env: { service: "kipivo-api" } });
const jsonSink: LogSink = (record) => {
  const logger = createLogger(record);
  logger.setLevel(record.level === "error" ? "error" : record.level === "warn" ? "warn" : "info");
  logger.emit();
};

export function writeLog(record: LogRecord) {
  jsonSink(record);
}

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

// Exception messages and causes can contain SQL parameters, URLs, or upstream response data.
const errorSummaries = new Map([
  ["TypeError", "An operation received an unexpected value."],
  ["RangeError", "A value was outside the permitted range."],
  ["SyntaxError", "An operation could not parse its input."],
  ["PostgresError", "A PostgreSQL operation failed."],
  ["S3Error", "An object storage operation failed."],
  ["TimeoutError", "An operation exceeded its deadline."],
  ["AbortError", "An operation was aborted."],
  ["DrizzleQueryError", "A database query failed."],
]);
const errorCodes = new Map([
  ["EACCES", "Permission denied."],
  ["ENOSPC", "Storage is full."],
  ["ENOENT", "A required file or directory was missing."],
  ["ECONNREFUSED", "A dependency refused the connection."],
  ["ECONNRESET", "A dependency reset the connection."],
  ["ETIMEDOUT", "A dependency timed out."],
]);

export function safeError(error: unknown): LogRecord {
  const name = error instanceof Error ? error.name : "Error";
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  return {
    errorName: errorSummaries.has(name) ? name : "Error",
    errorMessage:
      (typeof code === "string" ? errorCodes.get(code) : undefined) ??
      errorSummaries.get(name) ??
      "An internal operation failed.",
  };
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

export function logRoute(route: string, errorCode?: string) {
  const scope = request.getStore();
  if (!scope) return;
  if (/^\/[\w/*:.-]{1,160}$/.test(route)) scope.route = route;
  if (errorCode && /^[A-Z_]{1,64}$/.test(errorCode)) scope.error_code = errorCode;
}

export function observeRequest(
  sink: LogSink | undefined,
  handle: () => Promise<Response | undefined>,
  traceParent?: string | null,
) {
  const requestId = Bun.randomUUIDv7();
  const parsed = /^00-([a-f\d]{32})-[a-f\d]{16}-[a-f\d]{2}$/.exec(traceParent ?? "")?.[1];
  const trace = parsed && /[^0]/.test(parsed) ? parsed : requestId.replaceAll("-", "");
  const scope: Scope = {
    request_id: requestId,
    trace_id: trace,
    route: "(unmatched)",
    error_code: null,
    workspace_id: null,
    run_id: null,
    sink: sink ?? jsonSink,
  };
  const start = performance.now();
  return request.run(scope, async () => {
    const response = await handle();
    const status = response?.status ?? 101;
    log(status >= 500 ? "error" : "info", "http_request", {
      status,
      route: scope.route,
      trace_id: scope.trace_id,
      error_code: scope.error_code ?? (status >= 400 ? `HTTP_${status}` : null),
      duration_ms: Math.round(performance.now() - start),
    });
    if (!response) return;
    const headers = new Headers(response.headers);
    headers.set("X-Request-Id", requestId);
    headers.set("X-Trace-Id", trace);
    return new Response(response.body, { status, statusText: response.statusText, headers });
  });
}
