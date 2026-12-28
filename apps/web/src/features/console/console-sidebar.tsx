import type { Viewer } from "@kipivo/contract/api";
import { useTranslations } from "@kipivo/i18n/web";
import { Avatar, Drawer, KipivoIcon, Skeleton } from "@kipivo/ui";
import { Link } from "@tanstack/react-router";

export type ConsoleSection = "overview" | "sessions" | "services" | "device";

interface ConsoleSidebarProps {
  section: ConsoleSection;
  viewer: Viewer | null | undefined;
  showServices: boolean;
  sessionsCount: number | null;
  mobileOpen: boolean;
  onSelectSection: (section: ConsoleSection) => void;
  onOpenAccount: () => void;
  onCloseMobile: () => void;
}

const navItems: readonly {
  id: ConsoleSection;
  labelKey:
    | "console.navOverview"
    | "console.navSessions"
    | "console.navServices"
    | "console.navAuthorize";
  icon: string;
}[] = [
  {
    id: "overview",
    labelKey: "console.navOverview",
    icon: "M4 5.5A1.5 1.5 0 0 1 5.5 4h4A1.5 1.5 0 0 1 11 5.5v4A1.5 1.5 0 0 1 9.5 11h-4A1.5 1.5 0 0 1 4 9.5v-4ZM13 5.5A1.5 1.5 0 0 1 14.5 4h4A1.5 1.5 0 0 1 20 5.5v4a1.5 1.5 0 0 1-1.5 1.5h-4A1.5 1.5 0 0 1 13 9.5v-4ZM4 14.5A1.5 1.5 0 0 1 5.5 13h4a1.5 1.5 0 0 1 1.5 1.5v4A1.5 1.5 0 0 1 9.5 20h-4A1.5 1.5 0 0 1 4 18.5v-4ZM13 14.5a1.5 1.5 0 0 1 1.5-1.5h4a1.5 1.5 0 0 1 1.5 1.5v4a1.5 1.5 0 0 1-1.5 1.5h-4a1.5 1.5 0 0 1-1.5-1.5v-4Z",
  },
  {
    id: "sessions",
    labelKey: "console.navSessions",
    icon: "M3 5.5A1.5 1.5 0 0 1 4.5 4h15A1.5 1.5 0 0 1 21 5.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 14.5v-9ZM8 20h8m-4-4v4",
  },
  {
    id: "services",
    labelKey: "console.navServices",
    icon: "M14 11a5 5 0 1 0-1-4l-10 10v4h4v-3h3v-3h2l3-3Zm4-5h.01",
  },
  {
    id: "device",
    labelKey: "console.navAuthorize",
    icon: "M12 3 5 6v5c0 4.5 3 8.4 7 10 4-1.6 7-5.5 7-10V6l-7-3Zm-2.5 9.2 1.8 1.8 3.6-3.8",
  },
];

function SidebarBody({
  section,
  viewer,
  showServices,
  sessionsCount,
  isDrawer,
  onSelectSection,
  onOpenAccount,
  onCloseMobile,
}: {
  section: ConsoleSection;
  viewer: Viewer | null | undefined;
  showServices: boolean;
  sessionsCount: number | null;
  isDrawer: boolean;
  onSelectSection: (section: ConsoleSection) => void;
  onOpenAccount: () => void;
  onCloseMobile: () => void;
}) {
  const t = useTranslations("common");

  return (
    <div className="flex h-full flex-col">
      {/* Brand header (desktop sidebar; mobile Drawer renders its own header) */}
      {!isDrawer && (
        <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-line/70 px-4">
          <Link
            to="/"
            className="inline-flex min-w-0 items-center gap-2 rounded-lg px-1 py-0.5 text-[0.9375rem] font-semibold tracking-[-0.02em] outline-none focus-visible:bg-hover"
          >
            <KipivoIcon size={22} />
            <span>Kipivo</span>
            <span className="rounded-md border border-line bg-canvas px-1.5 py-0.5 text-[11px] font-medium text-secondary">
              {t("console.navLabel")}
            </span>
          </Link>
        </div>
      )}

      {/* Primary navigation */}
      <nav aria-label={t("console.sidebarLabel")} className="flex-1 overflow-y-auto px-3 py-4">
        <ul className="grid gap-1">
          {navItems.map((item) => {
            if (item.id === "services" && !showServices) return null;
            const active = section === item.id;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => {
                    onSelectSection(item.id);
                    if (isDrawer) onCloseMobile();
                  }}
                  className={`flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] outline-none transition-colors focus-visible:bg-hover focus-visible:text-ink focus-visible:shadow-[inset_0_0_0_1px_var(--color-border)] ${
                    active
                      ? "bg-hover font-medium text-ink shadow-[inset_0_0_0_1px_var(--color-line)]"
                      : "text-secondary hover:bg-hover/70 hover:text-ink"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                      className={active ? "shrink-0 text-ink" : "shrink-0 text-secondary"}
                    >
                      <path d={item.icon} />
                    </svg>
                    <span className="truncate">{t(item.labelKey)}</span>
                  </span>
                  {item.id === "sessions" && sessionsCount !== null && (
                    <span className="rounded-md bg-canvas px-1.5 py-0.5 font-mono text-[11px] text-secondary tabular-nums">
                      {sessionsCount}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>

        <div className="mt-4 border-t border-line pt-4">
          <Link
            to="/"
            onClick={() => {
              if (isDrawer) onCloseMobile();
            }}
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] text-secondary outline-none transition-colors hover:bg-hover/70 hover:text-ink focus-visible:bg-hover focus-visible:text-ink focus-visible:shadow-[inset_0_0_0_1px_var(--color-border)]"
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="shrink-0"
            >
              <path d="m15 18-6-6 6-6" />
            </svg>
            <span className="truncate">{t("console.backHome")}</span>
          </Link>
        </div>
      </nav>

      {/* Bottom account modal trigger */}
      <div className={`shrink-0 border-t border-line ${isDrawer ? "pt-3" : "p-3"}`}>
        {viewer ? (
          <button
            type="button"
            aria-label={isDrawer ? t("console.openAccount") : t("console.openAccountLabel")}
            onClick={() => {
              if (isDrawer) onCloseMobile();
              onOpenAccount();
            }}
            className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl border border-transparent px-2.5 py-2 text-left outline-none transition-colors hover:border-line hover:bg-hover/80 focus-visible:border-ink/25 focus-visible:bg-hover/80"
          >
            <Avatar
              name={viewer.name || viewer.email}
              size={32}
              status={viewer.emailVerified ? undefined : "away"}
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium text-ink">{viewer.name}</p>
              <p className="truncate text-[11.5px] text-secondary">{viewer.email}</p>
            </div>
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="shrink-0 text-secondary"
            >
              <path d="m9 18 6-6-6-6" />
            </svg>
          </button>
        ) : (
          <div className="flex items-center gap-2.5 px-2.5 py-2">
            <Skeleton width={32} height={32} radius={999} />
            <div className="grid flex-1 gap-1.5">
              <Skeleton width="5rem" height={12} radius={4} />
              <Skeleton width="7rem" height={10} radius={4} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function ConsoleSidebar({
  section,
  viewer,
  showServices,
  sessionsCount,
  mobileOpen,
  onSelectSection,
  onOpenAccount,
  onCloseMobile,
}: ConsoleSidebarProps) {
  const t = useTranslations("common");

  return (
    <>
      {/* Desktop persistent left sidebar */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-line bg-surface/70 backdrop-blur-xl lg:flex">
        <SidebarBody
          section={section}
          viewer={viewer}
          showServices={showServices}
          sessionsCount={sessionsCount}
          isDrawer={false}
          onSelectSection={onSelectSection}
          onOpenAccount={onOpenAccount}
          onCloseMobile={onCloseMobile}
        />
      </aside>

      {/* Mobile slide-over navigation drawer */}
      <Drawer
        side="left"
        open={mobileOpen}
        onOpenChange={(open) => {
          if (!open) onCloseMobile();
        }}
        title={
          <Link
            to="/"
            onClick={onCloseMobile}
            className="inline-flex min-w-0 items-center gap-2 rounded-lg px-1 py-0.5 text-[0.9375rem] font-semibold tracking-[-0.02em] outline-none focus-visible:bg-hover"
          >
            <KipivoIcon size={22} />
            <span>Kipivo</span>
            <span className="rounded-md border border-line bg-canvas px-1.5 py-0.5 text-[11px] font-medium text-secondary">
              {t("console.navLabel")}
            </span>
          </Link>
        }
        closeLabel={t("console.closeSidebar")}
        className="w-[17rem] max-w-[85vw] border-r border-line bg-surface text-ink lg:hidden"
      >
        <div className="-mx-2 h-full">
          <SidebarBody
            section={section}
            viewer={viewer}
            showServices={showServices}
            sessionsCount={sessionsCount}
            isDrawer
            onSelectSection={onSelectSection}
            onOpenAccount={onOpenAccount}
            onCloseMobile={onCloseMobile}
          />
        </div>
      </Drawer>
    </>
  );
}
