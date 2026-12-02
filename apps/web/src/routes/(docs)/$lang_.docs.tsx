import { createFileRoute, redirect } from "@tanstack/react-router";
import { docsUrlFor, loadDocsOrigin } from "../../features/marketing/public-seo";
import { parsePublicParams } from "../../features/marketing/public-site";

export const Route = createFileRoute("/(docs)/$lang_/docs")({
  params: { parse: parsePublicParams },
  beforeLoad: async ({ params }) => {
    const docs = await loadDocsOrigin();
    throw redirect({
      href: docsUrlFor(params.lang, docs),
      statusCode: 308,
      headers: { "Cache-Control": "no-store" },
    });
  },
});
