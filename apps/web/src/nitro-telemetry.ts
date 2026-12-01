import { createLogger, initLogger } from "evlog";
import { definePlugin } from "nitro";

const start = new WeakMap<object, number>();
function routeTemplate(path: string) {
  if (path === "/") return "/";
  const segment = path.split("/")[1];
  if (segment === "console" || segment === "ops") return `/${segment}/*`;
  if (segment === "en" || segment === "zh") return "/:locale/*";
  if (segment === "sign-in" || segment === "desktop-sign-in" || segment === "mobile-sign-in")
    return "/sign-in";
  if (segment === "dispatch") return "/dispatch";
  if (segment === "healthz") return "/healthz";
  return "(unmatched)";
}

export default definePlugin((app) => {
  initLogger({ pretty: false, redact: true, env: { service: "kipivo-web" } });
  app.hooks.hook("request", (event) => {
    start.set(event, performance.now());
  });
  app.hooks.hook("response", (response, event) => {
    const requestId = crypto.randomUUID();
    const trace = /^00-([a-f\d]{32})-[a-f\d]{16}-[a-f\d]{2}$/.exec(
      event.req.headers.get("traceparent") ?? "",
    )?.[1];
    const log = createLogger({
      event: "http_request",
      request_id: requestId,
      trace_id: trace ?? requestId.replaceAll("-", ""),
      route: routeTemplate(new URL(event.req.url).pathname),
      status: response.status,
      duration_ms: Math.round(performance.now() - (start.get(event) ?? performance.now())),
      workspace_id: null,
      run_id: null,
      error_code: response.status >= 500 ? "INTERNAL_SERVER_ERROR" : null,
    });
    log.setLevel(response.status >= 500 ? "error" : "info");
    log.emit();
  });
});
