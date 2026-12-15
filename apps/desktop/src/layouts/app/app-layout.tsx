import { ClientOnly } from "@tanstack/react-router";
import type { CSSProperties } from "react";
import { AuthView } from "../../features/auth/auth-view";
import { SessionGate, SessionLoading } from "../../features/auth/session-gate";
import { DesktopThemePicker } from "./desktop-theme-picker";

const dragRegionStyle = { "--app-region": "drag" } as CSSProperties;
const noDragRegionStyle = { "--app-region": "no-drag" } as CSSProperties;

export function AppLayout() {
  return (
    <main className="relative grid min-h-dvh place-items-center bg-[radial-gradient(ellipse_450px_320px_at_50%_42%,var(--color-glow),transparent)] px-6 py-20 [@media(max-height:560px)]:pt-14 [@media(max-height:560px)]:pb-4">
      <div aria-hidden="true" style={dragRegionStyle} className="fixed inset-x-0 top-0 h-11" />
      <aside style={noDragRegionStyle} className="absolute top-3 right-[22px] z-10">
        <ClientOnly>
          <DesktopThemePicker />
        </ClientOnly>
      </aside>
      <ClientOnly fallback={<SessionLoading />}>
        <SessionGate login={<AuthView />} />
      </ClientOnly>
    </main>
  );
}
