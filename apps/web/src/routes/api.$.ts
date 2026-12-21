import { createFileRoute } from "@tanstack/react-router";
import { proxyToApi } from "../server/api-proxy.server.ts";

export const Route = createFileRoute("/api/$")({
  server: {
    handlers: {
      GET: ({ request }) => proxyToApi(request),
      OPTIONS: ({ request }) => proxyToApi(request),
      POST: ({ request }) => proxyToApi(request),
    },
  },
});
