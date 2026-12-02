import { createFileRoute } from "@tanstack/react-router";
import { publicOrigin } from "../features/marketing/public-seo";

export const Route = createFileRoute("/robots.txt")({
  server: {
    handlers: {
      GET: () =>
        new Response(
          [
            "User-agent: *",
            ...[
              "/console",
              "/console/",
              "/workspaces/",
              "/sign-in",
              "/sign-up",
              "/two-factor",
              "/oauth/consent",
              "/desktop-sign-in",
              "/mobile-sign-in",
              "/forgot-password",
              "/reset-password",
              "/api/",
              "/rpc/",
              "/device",
            ].map((path) => `Disallow: ${path}`),
            `Sitemap: ${publicOrigin()}/sitemap.xml`,
            "",
          ].join("\n"),
          { headers: { "content-type": "text/plain; charset=utf-8" } },
        ),
    },
  },
});
