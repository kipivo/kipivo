import { createFileRoute } from "@tanstack/react-router";
import { DocsArticle } from "../../components/docs-article.js";
import { loadArticle } from "../../lib/source.js";

export const Route = createFileRoute("/docs/$")({
  loader: async ({ params, parentMatchPromise }) => {
    const { loaderData } = await parentMatchPromise;
    const slug = params._splat?.split("/").filter(Boolean).join("/");
    return loadArticle(loaderData?.pages, slug ? `/docs/${slug}` : "/docs");
  },
  component: DocsPageRoute,
});

function DocsPageRoute() {
  return <DocsArticle {...Route.useLoaderData()} />;
}
