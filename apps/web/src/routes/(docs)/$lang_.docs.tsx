import { createFileRoute } from "@tanstack/react-router";
import { loadPublicSettings, publicHead } from "../../public-seo";
import { PublicSite, parsePublicParams } from "../../public-site";

export const Route = createFileRoute("/(docs)/$lang_/docs")({
  params: { parse: parsePublicParams },
  loader: () => loadPublicSettings(),
  head: ({ params, loaderData }) => publicHead(params.lang, "docs", loaderData?.origin),
  component: Page,
});

function Page() {
  const { origin, androidApkUrl } = Route.useLoaderData();
  return (
    <PublicSite
      locale={Route.useParams().lang}
      page="docs"
      origin={origin}
      androidApkUrl={androidApkUrl}
    />
  );
}
