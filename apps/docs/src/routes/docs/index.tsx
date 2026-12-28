import { createFileRoute } from "@tanstack/react-router";
import { DocsArticle } from "../../components/docs-article.js";
import { loadArticle } from "../../lib/source.js";

export const Route = createFileRoute("/docs/")({
  loader: async ({ parentMatchPromise }) => {
    const { loaderData } = await parentMatchPromise;
    return loadArticle(loaderData?.pages, "/docs");
  },
  component: DocsIndexRoute,
});

function DocsIndexRoute() {
  return <DocsArticle {...Route.useLoaderData()} />;
}
