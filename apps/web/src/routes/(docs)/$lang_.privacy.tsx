import { createFileRoute } from "@tanstack/react-router";
import { loadPublicSettings, publicHead } from "../../features/marketing/public-seo";
import { PublicSite, parsePublicParams } from "../../features/marketing/public-site";

export const Route = createFileRoute("/(docs)/$lang_/privacy")({
  params: { parse: parsePublicParams },
  loader: () => loadPublicSettings(),
  head: ({ params, loaderData }) => publicHead(params.lang, "privacy", loaderData?.origin),
  component: Page,
});

function Page() {
  const { origin, docsOrigin } = Route.useLoaderData();
  return (
    <PublicSite
      locale={Route.useParams().lang}
      page="privacy"
      origin={origin}
      docsOrigin={docsOrigin}
    />
  );
}
