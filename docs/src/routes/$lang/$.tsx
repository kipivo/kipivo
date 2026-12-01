import { createFileRoute, notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { staticFunctionMiddleware } from "@tanstack/start-static-server-functions";
import browserCollections from "collections/browser";
import { useFumadocsLoader } from "fumadocs-core/source/client";
import { DocsLayout } from "@fumadocs/base-ui/layouts/docs";
import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
} from "@fumadocs/base-ui/layouts/docs/page";
import defaultMdxComponents from "@fumadocs/base-ui/mdx";
import { baseOptions } from "../../lib/layout.shared";
import { buildDocsHead, docsOrigin, isDocsLocale, type DocsLocale } from "../../lib/site";
import { source } from "../../lib/source";

interface PageRequest {
  lang: DocsLocale;
  slugs: string[];
}

const loadDocPage = createServerFn({ method: "GET" })
  .validator((data: PageRequest) => data)
  .middleware([staticFunctionMiddleware])
  .handler(async ({ data }) => {
    const page = source.getPage(data.slugs, data.lang);
    if (!page) throw notFound();
    return {
      path: page.path,
      locale: data.lang,
      slugs: data.slugs,
      title: page.data.title,
      description: page.data.description,
      origin: docsOrigin(),
      pageTree: await source.serializePageTree(source.getPageTree(data.lang)),
    };
  });

const clientLoader = browserCollections.docs.createClientLoader<undefined>({
  id: "kipivo-docs",
  component({ toc, frontmatter, default: MDX }) {
    return (
      <DocsPage toc={toc}>
        <DocsTitle>{frontmatter.title}</DocsTitle>
        <DocsDescription>{frontmatter.description}</DocsDescription>
        <DocsBody>
          <MDX components={{ ...defaultMdxComponents }} />
        </DocsBody>
      </DocsPage>
    );
  },
});

export const Route = createFileRoute("/$lang/$")({
  loader: async ({ params }) => {
    if (!isDocsLocale(params.lang)) throw notFound();
    const slugs = params._splat?.split("/").filter(Boolean) ?? [];
    const data = await loadDocPage({ data: { lang: params.lang, slugs } });
    await clientLoader.preload(data.path);
    return data;
  },
  head: ({ loaderData }) => {
    if (!loaderData) return {};
    return buildDocsHead({
      locale: loaderData.locale,
      slugs: loaderData.slugs,
      title: loaderData.title,
      description: loaderData.description,
      origin: loaderData.origin,
    });
  },
  component: DocPageView,
});

function DocPageView() {
  const data = useFumadocsLoader(Route.useLoaderData());

  return (
    <DocsLayout {...baseOptions(data.locale)} tree={data.pageTree}>
      {clientLoader.useContent(data.path)}
    </DocsLayout>
  );
}
