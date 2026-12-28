import { notFound } from "@tanstack/react-router";
import { loader } from "fumadocs-core/source";
import { defineDocs } from "fumadocs-mdx/macro";

export const docs = defineDocs({
  dir: "content/docs",
});

export const source = loader(docs.toFumadocsSource(), {
  baseUrl: "/docs",
});

export async function loadArticle(
  pages: { url: string; path: string }[] | undefined,
  href: string,
) {
  const entry = pages?.find((page) => page.url === href);
  const page = entry && docs.getPage(entry.path);
  if (!page) throw notFound();
  await page.preload();
  return { path: entry.path };
}
