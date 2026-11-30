import type { WideEvent } from "evlog";
import { toOTLPLogRecord } from "evlog/otlp";
import { toPostHogEvent } from "evlog/posthog";
import { z } from "zod";
import type { LogRecord } from "../observability";

export type TelemetryOptions = {
  posthog?: { apiKey: string; host: string };
  otlp?: { endpoint: string };
  alert?: { url: string; provider: "generic" | "slack" | "feishu" | "telegram"; chatId?: string };
  fetch?: typeof globalThis.fetch;
};

export const clientDiagnostic = z.strictObject({
  platform: z.enum(["web", "desktop", "mobile", "tauri"]),
  version: z.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}$/),
  kind: z.enum(["error", "rejection", "panic"]),
  frames: z
    .array(
      z.strictObject({
        line: z.number().int().min(1).max(9_999_999),
        column: z.number().int().min(0).max(9_999_999),
      }),
    )
    .max(12),
});

function httpsUrl(raw: string) {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new Error("Invalid telemetry endpoint");
  }
  return url;
}

function externalFields(record: LogRecord): WideEvent {
  const route =
    typeof record.route === "string" && /^\/[a-z0-9/*:._-]{1,160}$/i.test(record.route)
      ? record.route
      : undefined;
  return {
    timestamp: new Date().toISOString(),
    service: "kipivo-api",
    environment: "production",
    level: record.level === "error" ? "error" : "info",
    event: record.event === "http_request" ? "http_request" : "lifecycle",
    route,
    status: typeof record.status === "number" ? record.status : undefined,
    duration_ms: typeof record.duration_ms === "number" ? record.duration_ms : undefined,
    trace_id:
      typeof record.trace_id === "string" && /^[a-f\d]{32}$/.test(record.trace_id)
        ? record.trace_id
        : undefined,
  };
}

export function createTelemetry(options: TelemetryOptions = {}) {
  const transport = options.fetch ?? fetch;
  const posthog = options.posthog;
  const posthogUrl = posthog ? new URL("/batch/", httpsUrl(posthog.host)) : undefined;
  const otlp = options.otlp ? httpsUrl(options.otlp.endpoint) : undefined;
  const alert = options.alert;
  const alertUrl = alert ? httpsUrl(alert.url) : undefined;
  if (alert?.provider === "telegram" && (!alert.chatId || !/^-?\d+$/.test(alert.chatId))) {
    throw new Error("Telegram SLO alerts require a chat ID");
  }
  let pending = 0;
  let counters = { requests: 0, errors: 0, pushes: 0 };

  async function send(url: URL, body: unknown) {
    const response = await transport(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    void response.body?.cancel().catch(() => {});
    if (!response.ok) throw new Error("Telemetry delivery failed");
  }

  function enqueue(work: () => Promise<void>) {
    if (pending >= 16) return;
    pending++;
    void work()
      .catch(() => {})
      .finally(() => {
        pending--;
      });
  }

  return {
    enabled: !!posthogUrl,
    alertsEnabled: !!alertUrl,
    record(record: LogRecord) {
      if (record.event === "http_request" && typeof record.status === "number") {
        counters.requests++;
        if (record.status >= 500) counters.errors++;
      }
      const event = externalFields(record);
      if (otlp)
        enqueue(() =>
          send(otlp, {
            resourceLogs: [
              {
                resource: {
                  attributes: [{ key: "service.name", value: { stringValue: "kipivo-api" } }],
                },
                scopeLogs: [{ scope: { name: "evlog" }, logRecords: [toOTLPLogRecord(event)] }],
              },
            ],
          }),
        );
      const lifecycle = ["login_succeeded", "runner_registered", "account_deleted"].includes(
        String(record.event),
      );
      if (posthog && posthogUrl && (Number(record.status) >= 500 || lifecycle)) {
        const captured = toPostHogEvent(event, {
          ...posthog,
          mode: "events",
          eventName: lifecycle ? String(record.event) : "$exception",
        });
        if (!lifecycle) {
          captured.properties.$exception_fingerprint = [
            "Kipivo HTTP response",
            String(record.status),
            event.route ?? "(unmatched)",
          ];
          captured.properties.$exception_list = [
            {
              type: "HTTPError",
              value: "Kipivo HTTP request failed",
              mechanism: { handled: true, synthetic: true },
            },
          ];
        }
        enqueue(() => send(posthogUrl, { api_key: posthog.apiKey, batch: [captured] }));
      }
    },
    pushFailure() {
      counters.pushes++;
    },
    takeCounters() {
      const value = counters;
      counters = { requests: 0, errors: 0, pushes: 0 };
      return value;
    },
    async diagnostic(value: z.infer<typeof clientDiagnostic>) {
      if (!posthog || !posthogUrl) return false;
      enqueue(() =>
        send(posthogUrl, {
          api_key: posthog.apiKey,
          batch: [
            {
              distinct_id: crypto.randomUUID(),
              event: "$exception",
              properties: {
                $process_person_profile: false,
                platform: value.platform,
                version: value.version,
                $exception_list: [
                  {
                    type: value.kind,
                    value: "Kipivo diagnostic",
                    stacktrace: {
                      type: "raw",
                      frames: value.frames.map(({ line, column }) => ({
                        filename: "app",
                        lineno: line,
                        colno: column,
                        in_app: true,
                      })),
                    },
                    mechanism: { handled: false, synthetic: false },
                  },
                ],
              },
            },
          ],
        }),
      );
      return true;
    },
    async alert(code: string) {
      if (!alert || !alertUrl) return;
      const message = "Kipivo SLO: " + code;
      const body = {
        generic: { event: code },
        slack: { text: message },
        feishu: { msg_type: "text", content: { text: message } },
        telegram: { chat_id: alert.chatId, text: message },
      }[alert.provider];
      await send(alertUrl, body);
    },
  };
}
export type Telemetry = ReturnType<typeof createTelemetry>;
