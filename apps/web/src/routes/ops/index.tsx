import { createFileRoute } from "@tanstack/react-router";
import { OpsDashboard } from "../../features/ops/ops-dashboard";

export const Route = createFileRoute("/ops/")({
  component: () => <OpsDashboard panel="overview" />,
});
