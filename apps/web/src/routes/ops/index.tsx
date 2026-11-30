import { createFileRoute } from "@tanstack/react-router";
import { OpsDashboard } from "../../ops-dashboard";

export const Route = createFileRoute("/ops/")({
  component: () => <OpsDashboard panel="overview" />,
});
