import { createFileRoute, Outlet } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { useFumadocsLoader } from "fumadocs-core/source/client";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { baseOptions } from "../../lib/layout.shared.js";
import { source } from "../../lib/source.js";

// The browser MDX collection can load modules, but only the server has the page tree.
const loadDocs = createServerFn({ method: "GET" }).handler(async () => ({
  tree: await source.serializePageTree(source.getPageTree()),
  pages: source.getPages().map(({ url, data }) => ({ url, path: data.info.path })),
}));

export const Route = createFileRoute("/docs")({
  loader: () => loadDocs(),
  staleTime: Infinity,
  component: DocsRoot,
});

function DocsRoot() {
  const { tree } = useFumadocsLoader(Route.useLoaderData());
  return (
    <DocsLayout {...baseOptions()} tree={tree}>
      <Outlet />
    </DocsLayout>
  );
}
