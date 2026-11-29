import { createFileRoute } from "@tanstack/react-router";
import { PublicSite, parsePublicParams, publicHead } from "../../public-site";

export const Route = createFileRoute("/(marketing)/$lang")({
  params: { parse: parsePublicParams },
  head: ({ params }) => publicHead(params.lang, false),
  component: Page,
});

function Page() {
  return <PublicSite locale={Route.useParams().lang} />;
}
