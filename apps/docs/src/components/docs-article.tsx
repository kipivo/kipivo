import { notFound } from "@tanstack/react-router";
import { DocsBody, DocsPage, DocsTitle } from "fumadocs-ui/layouts/docs/page";
import { use } from "react";
import { docs } from "../lib/source.js";
import { getMDXComponents } from "./mdx.js";

export function DocsArticle({ path }: { path: string }) {
  const page = docs.getPage(path);
  if (!page) throw notFound();

  const { toc } = use(page.load());
  const MDX = page.body;

  return (
    <DocsPage toc={toc}>
      <DocsTitle>{page.title}</DocsTitle>
      {page.description ? (
        <p className="mb-8 text-lg text-fd-muted-foreground">{page.description}</p>
      ) : null}
      <DocsBody>
        <MDX components={getMDXComponents()} />
      </DocsBody>
    </DocsPage>
  );
}
