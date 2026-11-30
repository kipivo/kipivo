import { createFileRoute, Outlet } from "@tanstack/react-router";
import { useLocale } from "@kipivo/i18n";
import { translate } from "@kipivo/i18n/copy";
import { checkOpsAccess } from "../../ops-access";

export const Route = createFileRoute("/ops")({
  loader: () => checkOpsAccess(),
  component: Layout,
});

function Layout() {
  const locale = useLocale();
  const allowed = Route.useLoaderData();
  return (
    <main className="mx-auto grid max-w-6xl gap-5 px-4 py-6">
      <h1 className="text-2xl font-semibold">{translate(locale, "ops.title")}</h1>
      {allowed ? <Outlet /> : <p role="alert">{translate(locale, "ops.denied")}</p>}
    </main>
  );
}
