import { ClientOnly, createFileRoute, Outlet } from "@tanstack/react-router";
import { ThemePicker } from "@kipivo/ui";

export const Route = createFileRoute("/(app)/_layout")({
  component: AppLayout,
});

function AppLayout() {
  return (
    <main className="relative grid min-h-dvh place-items-center bg-[radial-gradient(ellipse_450px_320px_at_50%_42%,var(--color-glow),transparent)] px-6 py-20">
      <aside className="absolute top-5 right-[22px]">
        <ClientOnly>
          <ThemePicker />
        </ClientOnly>
      </aside>
      <Outlet />
    </main>
  );
}
