import { ClientOnly, createFileRoute, Outlet } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { isMyGo } from "mygo-runtime";
import { ThemePicker, type Theme } from "@kipivo/ui";
import { Desktop } from "../../../mygo.gen";
import { applyDocumentTheme, readStoredTheme, writeStoredTheme } from "../../../theme";

export const Route = createFileRoute("/(app)/_layout")({
  component: AppLayout,
});

function DesktopThemePicker() {
  const [theme, setTheme] = useState<Theme>(() => readStoredTheme());

  useEffect(() => {
    applyDocumentTheme(theme);
  }, [theme]);

  function handleChange(next: Theme) {
    setTheme(next);
    applyDocumentTheme(next);
    writeStoredTheme(next);
    if (isMyGo()) {
      void Desktop.setTheme(next).catch(() => {});
    }
  }

  return <ThemePicker value={theme} onChange={handleChange} />;
}

function AppLayout() {
  return (
    <main className="relative grid min-h-dvh place-items-center bg-[radial-gradient(ellipse_450px_320px_at_50%_42%,var(--color-glow),transparent)] px-6 py-20">
      <aside className="absolute top-5 right-[22px]">
        <ClientOnly>
          <DesktopThemePicker />
        </ClientOnly>
      </aside>
      <Outlet />
    </main>
  );
}
