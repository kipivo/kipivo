import { ClientOnly, Outlet } from "@tanstack/react-router";
import type { CSSProperties } from "react";
import { DesktopThemePicker } from "./DesktopThemePicker";

const dragRegionStyle = { "--app-region": "drag" } as CSSProperties;
const noDragRegionStyle = { "--app-region": "no-drag" } as CSSProperties;

export function AppLayout() {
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
