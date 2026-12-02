import { createFileRoute } from "@tanstack/react-router";
import { loadPublicSettings, publicHead } from "../../features/marketing/public-seo";
import { PublicSite, parsePublicParams } from "../../features/marketing/public-site";

export const Route = createFileRoute("/(marketing)/$lang")({
  params: { parse: parsePublicParams },
  loader: () => loadPublicSettings(),
  head: ({ params, loaderData }) => publicHead(params.lang, "home", loaderData?.origin),
  component: Page,
});

function Page() {
  const { origin, docsOrigin, androidApkUrl } = Route.useLoaderData();
  return (
    <PublicSite
      locale={Route.useParams().lang}
      page="home"
      origin={origin}
      docsOrigin={docsOrigin}
      androidApkUrl={androidApkUrl}
    />
  );
}
