import { createFileRoute, Outlet } from "@tanstack/react-router";
import { useLocale } from "@kipivo/i18n";
import { opsDenied, opsTitle } from "@kipivo/i18n/messages";
import { checkOpsAccess } from "../../features/ops/ops-access";

export const Route = createFileRoute("/ops")({
  loader: () => checkOpsAccess(),
  component: Layout,
});

function Layout() {
  const { t } = useLocale();
  const allowed = Route.useLoaderData();
  return (
    <main
      id="main"
      tabIndex={-1}
      className="mx-auto grid w-full min-w-0 max-w-7xl gap-5 px-4 py-6 sm:px-8 sm:py-9"
    >
      <h1 className="border-b border-border pb-4 text-3xl font-semibold tracking-tight">
        {t(opsTitle)}
      </h1>
      {allowed ? <Outlet /> : <p role="alert">{t(opsDenied)}</p>}
    </main>
  );
}
