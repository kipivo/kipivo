import { createFileRoute } from "@tanstack/react-router";
import { proxyToApiUpstream } from "../lib/upstream-proxy";

export const Route = createFileRoute("/rpc/$")({
  server: {
    handlers: {
      GET: ({ request }) => proxyToApiUpstream(request),
      POST: ({ request }) => proxyToApiUpstream(request),
      PUT: ({ request }) => proxyToApiUpstream(request),
      PATCH: ({ request }) => proxyToApiUpstream(request),
      DELETE: ({ request }) => proxyToApiUpstream(request),
    },
  },
});
