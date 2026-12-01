import { createFileRoute } from "@tanstack/react-router";
import { docsOrigin } from "../lib/site";
import { source } from "../lib/source";

export const Route = createFileRoute("/sitemap.xml")({
  server: {
    handlers: {
      GET: () => {
        const origin = docsOrigin();
        const urls = source
          .getPages()
          .map((page) => `<url><loc>${new URL(page.url, origin).href}</loc></url>`);
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join("")}</urlset>`,
          { headers: { "content-type": "application/xml; charset=utf-8" } },
        );
      },
    },
  },
});
