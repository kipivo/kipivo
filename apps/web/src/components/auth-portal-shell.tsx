import { usePreferences, useTranslations } from "@kipivo/i18n/web";
import { KipivoIcon } from "@kipivo/ui";
import { Link, useHydrated } from "@tanstack/react-router";
import type { ReactNode } from "react";
import alpinePeaksUrl from "../assets/images/alpine-peaks.webp";
import { WebPreferences } from "./web-preferences.js";

interface AuthPortalShellProps {
  children: ReactNode;
  showDeviceLink?: boolean;
}

export function AuthPortalShell({ children, showDeviceLink = false }: AuthPortalShellProps) {
  const hydrated = useHydrated();
  const t = useTranslations("common");
  const preferences = usePreferences();

  return (
    <div className="relative isolate flex min-h-dvh flex-col overflow-x-clip bg-canvas text-ink">
      {/* Full-bleed atmospheric alpine horizon (no outer header bar) */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10">
        <div className="web-backdrop-glow absolute inset-0" />
        <img
          src={alpinePeaksUrl}
          alt=""
          className="absolute inset-0 size-full object-cover object-center opacity-[0.18] dark:opacity-[0.28]"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-canvas/85 via-canvas/70 to-canvas/95 dark:from-[#08090c]/88 dark:via-[#08090c]/68 dark:to-[#08090c]/96" />
      </div>

      {/* Quiet floating corner controls — no boxed header bar */}
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-5 pt-5 sm:px-8 sm:pt-7">
        <Link
          to="/"
          className="inline-flex items-center gap-2.5 rounded-full pr-1 text-[0.9375rem] font-semibold tracking-[-0.02em] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <span className="grid size-8 place-items-center rounded-xl border border-line bg-surface/85 shadow-[0_1px_2px_rgba(0,0,0,0.06)] backdrop-blur-md">
            <KipivoIcon size={20} />
          </span>
          <span>Kipivo</span>
        </Link>

        <div className="flex flex-wrap items-center gap-2">
          {showDeviceLink && (
            <Link to="/device" className="btn-pill-sm hidden sm:inline-flex">
              {t("landing.navDevice")}
            </Link>
          )}
          <WebPreferences {...preferences} disabled={!hydrated} />
        </div>
      </div>

      {/* Centered auth / account stage */}
      <main className="grid flex-1 place-items-center px-5 pt-8 pb-16 sm:px-8 sm:pb-24">
        {children}
      </main>
    </div>
  );
}
