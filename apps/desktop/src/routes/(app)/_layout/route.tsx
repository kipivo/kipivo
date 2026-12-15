import { ClientOnly, createFileRoute, Outlet } from "@tanstack/react-router";
import { useEffect, useState, type CSSProperties } from "react";
import { isMyGo } from "mygo-runtime";
import { ThemePicker, type Theme } from "@kipivo/ui";
import { Desktop } from "../../../mygo.gen";
import {
  THEME_SELECTED,
  applyDocumentTheme,
  readStoredTheme,
  writeStoredTheme,
} from "../../../theme";

const dragRegionStyle = { "--app-region": "drag" } as CSSProperties;
const noDragRegionStyle = { "--app-region": "no-drag" } as CSSProperties;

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

  useEffect(() => {
    const onSelect = (event: Event) => handleChange((event as CustomEvent<Theme>).detail);
    window.addEventListener(THEME_SELECTED, onSelect);
    return () => window.removeEventListener(THEME_SELECTED, onSelect);
  }, []);

  return <ThemePicker value={theme} onChange={handleChange} />;
}

function AppLayout() {
  return (
    <main className="relative grid min-h-dvh place-items-center bg-[radial-gradient(ellipse_450px_320px_at_50%_42%,var(--color-glow),transparent)] px-6 py-20">
      <div aria-hidden="true" style={dragRegionStyle} className="fixed inset-x-0 top-0 h-11" />
      <aside style={noDragRegionStyle} className="absolute top-3 right-[22px] z-10">
        <ClientOnly>
          <DesktopThemePicker />
        </ClientOnly>
      </aside>
      <Outlet />
    </main>
  );
}
