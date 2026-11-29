import { createFileRoute } from "@tanstack/react-router";
import { PublicSite, parsePublicParams, publicHead } from "../../public-site";

export const Route = createFileRoute("/(docs)/$lang_/docs")({
  params: { parse: parsePublicParams },
  head: ({ params }) => publicHead(params.lang, true),
  component: Page,
});

function Page() {
  return <PublicSite locale={Route.useParams().lang} docs />;
}
