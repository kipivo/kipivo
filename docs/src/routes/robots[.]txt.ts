import { createFileRoute } from "@tanstack/react-router";
import { docsOrigin } from "../lib/site";

export const Route = createFileRoute("/robots.txt")({
  server: {
    handlers: {
      GET: () =>
        new Response(
          ["User-agent: *", "Allow: /", `Sitemap: ${docsOrigin()}/sitemap.xml`, ""].join("\n"),
          { headers: { "content-type": "text/plain; charset=utf-8" } },
        ),
    },
  },
});
