import type { MiddlewareHandler } from "hono";

const routes = new Map<string, { methods: readonly string[]; bearer: boolean }>([
  ["/api/auth/device/code", { methods: ["POST"], bearer: false }],
  ["/api/auth/device/token", { methods: ["POST"], bearer: false }],
  ["/api/auth/get-session", { methods: ["GET"], bearer: true }],
  ["/api/auth/sign-out", { methods: ["POST"], bearer: true }],
  ["/api/desktop/preferences", { methods: ["GET", "POST"], bearer: true }],
  ["/api/desktop/web-search", { methods: ["POST"], bearer: true }],
  ["/api/desktop/web-search/credential", { methods: ["GET", "POST", "DELETE"], bearer: true }],
]);

export function checkOrigin(baseURL: string): MiddlewareHandler {
  const desktop = new Set(["tauri://localhost", "http://tauri.localhost"]);
  if (["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseURL).hostname)) {
    desktop.add("http://127.0.0.1:1420");
  }
  return async (c, next) => {
    const origin = c.req.header("Origin");
    const { method } = c.req;
    const reject = () => c.json({ error: "INVALID_ORIGIN" }, 403);
    const route = routes.get(new URL(c.req.url).pathname);
    const auth = c.req.header("Authorization");
    const mutating =
      method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
    if (!origin || !desktop.has(origin)) {
      if (
        auth !== undefined ||
        route?.bearer === false ||
        method === "OPTIONS" ||
        (mutating && origin !== baseURL)
      )
        return reject();
      return next();
    }

    // Device approval and all cookie-backed operations stay on the public website.
    if (!route || c.req.header("Cookie") !== undefined) return reject();
    if (method === "OPTIONS") {
      const requested = c.req.header("Access-Control-Request-Headers");
      const allowed = route.bearer ? ["content-type", "authorization"] : ["content-type"];
      const requestedMethod = c.req.header("Access-Control-Request-Method") ?? "";
      if (
        !route.methods.includes(requestedMethod) ||
        requested?.split(",").some((name) => !allowed.includes(name.trim().toLowerCase()))
      )
        return reject();
      c.header("Access-Control-Allow-Methods", route.methods.join(", "));
      c.header("Access-Control-Allow-Headers", allowed.join(", "));
      c.header("Cache-Control", "no-store");
    } else {
      if (
        !route.methods.includes(method) ||
        (route.bearer ? !/^Bearer \S+$/i.test(auth ?? "") : auth !== undefined)
      )
        return reject();
      await next();
      c.header("Set-Cookie", undefined);
      c.header("Access-Control-Expose-Headers", "Retry-After, X-Retry-After");
    }
    c.header("Vary", "Origin", { append: true });
    c.header("Access-Control-Allow-Origin", origin);
    if (method === "OPTIONS") return c.body(null, 204);
  };
}
