import { createFileRoute, redirect } from "@tanstack/react-router";
import { requestLocale } from "../../locale";
import { docsUrlFor, loadDocsOrigin } from "../../features/marketing/public-seo";

export const Route = createFileRoute("/(docs)/docs")({
  beforeLoad: async () => {
    const [locale, docs] = await Promise.all([requestLocale(), loadDocsOrigin()]);
    throw redirect({
      href: docsUrlFor(locale, docs),
      headers: { "Cache-Control": "no-store" },
    });
  },
});
