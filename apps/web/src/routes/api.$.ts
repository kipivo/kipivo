import { createFileRoute } from "@tanstack/react-router";
import { proxyToApi } from "../server/api-proxy.server.js";

export const Route = createFileRoute("/api/$")({
  server: {
    handlers: {
      GET: ({ request }) => proxyToApi(request),
      OPTIONS: ({ request }) => proxyToApi(request),
      POST: ({ request }) => proxyToApi(request),
      PUT: ({ request }) => proxyToApi(request),
      PATCH: ({ request }) => proxyToApi(request),
      DELETE: ({ request }) => proxyToApi(request),
    },
  },
});
