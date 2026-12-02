import * as m from "@kipivo/i18n/messages";
import type { Locale } from "@kipivo/i18n/runtime";
import {
  BotIcon,
  CheckmarkCircle02Icon,
  ComputerTerminal01Icon,
  GitMergeIcon,
  Globe02Icon,
  Icon,
  LaptopIcon,
  Shield01Icon,
  SmartPhone01Icon,
} from "@kipivo/ui/icons";

export function PublicCapabilities({ locale }: { locale: Locale }) {
  const copy = (message: typeof m.publicDocsTitle) => message({}, { locale });

  return (
    <section
      aria-labelledby="capabilities"
      className="grid gap-8 border-t border-border py-14 sm:py-20"
    >
      <h2
        id="capabilities"
        className="max-w-[24ch] text-3xl font-semibold tracking-tight text-balance sm:text-5xl"
      >
        {copy(m.publicCapabilitiesTitle)}
      </h2>

      <div className="grid gap-4 lg:grid-cols-12">
        {/* Wide focal panel: Local security boundary */}
        <article className="flex flex-col justify-between gap-6 rounded-panel border border-border bg-card p-6 shadow-card sm:p-8 lg:col-span-7">
          <div className="grid gap-3">
            <span className="grid size-10 place-items-center rounded-control bg-accent text-accent-foreground">
              <Icon icon={Shield01Icon} size={20} aria-hidden />
            </span>
            <h3 className="text-xl font-semibold tracking-tight sm:text-2xl">
              {copy(m.publicCapBoundaryTitle)}
            </h3>
            <p className="max-w-[58ch] text-sm leading-relaxed text-muted-foreground sm:text-base">
              {copy(m.publicCapBoundaryDetail)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4 font-mono text-xs text-muted-foreground">
            <span className="rounded-control bg-muted px-2.5 py-1 text-foreground">
              ~/.kipivo/worktrees
            </span>
            <span className="rounded-control bg-muted px-2.5 py-1 text-foreground">
              base_sha .kipivo.toml
            </span>
            <span className="rounded-control bg-muted px-2.5 py-1 text-foreground">
              env allowlist
            </span>
          </div>
        </article>

        {/* Companion panel: Multi-surface & IM */}
        <article className="flex flex-col justify-between gap-6 rounded-panel border border-border bg-sidebar p-6 text-sidebar-foreground sm:p-8 lg:col-span-5">
          <div className="grid gap-3">
            <span className="grid size-10 place-items-center rounded-control border border-border bg-card text-foreground">
              <Icon icon={Globe02Icon} size={20} aria-hidden />
            </span>
            <h3 className="text-xl font-semibold tracking-tight sm:text-2xl">
              {copy(m.publicCapSurfacesTitle)}
            </h3>
            <p className="text-sm leading-relaxed text-muted-foreground sm:text-base">
              {copy(m.publicCapSurfacesDetail)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-sidebar-border pt-4 text-xs font-medium text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 text-foreground">
              <Icon icon={Globe02Icon} size={15} aria-hidden />
              Web
            </span>
            <span className="inline-flex items-center gap-1.5 text-foreground">
              <Icon icon={LaptopIcon} size={15} aria-hidden />
              Desktop
            </span>
            <span className="inline-flex items-center gap-1.5 text-foreground">
              <Icon icon={SmartPhone01Icon} size={15} aria-hidden />
              Mobile
            </span>
            <span className="inline-flex items-center gap-1.5 text-foreground">
              <Icon icon={ComputerTerminal01Icon} size={15} aria-hidden />
              CLI
            </span>
          </div>
        </article>

        {/* Lower left panel: Approvals */}
        <article className="flex flex-col justify-between gap-5 rounded-panel border border-border bg-sidebar p-6 text-sidebar-foreground sm:p-8 lg:col-span-5">
          <div className="grid gap-3">
            <span className="grid size-10 place-items-center rounded-control border border-border bg-card text-foreground">
              <Icon icon={CheckmarkCircle02Icon} size={20} aria-hidden />
            </span>
            <h3 className="text-xl font-semibold tracking-tight">
              {copy(m.publicCapApprovalsTitle)}
            </h3>
            <p className="text-sm leading-relaxed text-muted-foreground sm:text-base">
              {copy(m.publicCapApprovalsDetail)}
            </p>
          </div>
          <div className="flex flex-wrap gap-2 border-t border-sidebar-border pt-4 font-mono text-xs text-muted-foreground">
            <span className="rounded-control border border-border bg-card px-2 py-0.5 text-foreground">
              analyze_then_do
            </span>
            <span className="rounded-control border border-border bg-card px-2 py-0.5 text-foreground">
              wait_for_go
            </span>
            <span className="rounded-control border border-border bg-card px-2 py-0.5 text-foreground">
              kipivo away on
            </span>
          </div>
        </article>

        {/* Lower right panel: BYOS & BYOK */}
        <article className="flex flex-col justify-between gap-5 rounded-panel border border-border bg-card p-6 shadow-card sm:p-8 lg:col-span-7">
          <div className="grid gap-3">
            <span className="grid size-10 place-items-center rounded-control bg-accent text-accent-foreground">
              <Icon icon={BotIcon} size={20} aria-hidden />
            </span>
            <h3 className="text-xl font-semibold tracking-tight">
              {copy(m.publicCapRuntimeTitle)}
            </h3>
            <p className="max-w-[58ch] text-sm leading-relaxed text-muted-foreground sm:text-base">
              {copy(m.publicCapRuntimeDetail)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <Icon icon={GitMergeIcon} size={15} aria-hidden />
              Squash / Rebase / Fast-forward / Keep branch
            </span>
          </div>
        </article>
      </div>
    </section>
  );
}
