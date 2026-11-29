import { createFileRoute } from "@tanstack/react-router";
import { loadPublicSettings, publicHead } from "../../public-seo";
import { PublicSite, parsePublicParams } from "../../public-site";

export const Route = createFileRoute("/(docs)/$lang_/terms")({
  params: { parse: parsePublicParams },
  loader: () => loadPublicSettings(),
  head: ({ params, loaderData }) => publicHead(params.lang, "terms", loaderData?.origin),
  component: Page,
});

function Page() {
  return (
    <PublicSite
      locale={Route.useParams().lang}
      page="terms"
      origin={Route.useLoaderData().origin}
    />
  );
}
