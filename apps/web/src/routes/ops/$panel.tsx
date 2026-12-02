import { createFileRoute, notFound } from "@tanstack/react-router";
import { OpsDashboard } from "../../features/ops/ops-dashboard";

export const Route = createFileRoute("/ops/$panel")({
  loader: ({ params }) => {
    if (params.panel !== "overview" && params.panel !== "accounts" && params.panel !== "audit")
      throw notFound();
    return params.panel;
  },
  component: Panel,
});
function Panel() {
  return <OpsDashboard panel={Route.useLoaderData()} />;
}
