import * as m from "@kipivo/i18n/messages";
import type { Locale } from "@kipivo/i18n/runtime";
import { Badge } from "@kipivo/ui";
import {
  CheckmarkCircle02Icon,
  Clock01Icon,
  GitMergeIcon,
  GitPullRequestIcon,
  Icon,
  InboxIcon,
  TaskDone01Icon,
} from "@kipivo/ui/icons";
import { useState } from "react";

type ScenarioId = "review" | "running" | "done";

export function PublicProof({ locale }: { locale: Locale }) {
  const copy = (message: typeof m.publicDocsTitle) => message({}, { locale });
  const [active, setActive] = useState<ScenarioId>("review");

  const scenarios = [
    {
      id: "review" as const,
      tone: "warning" as const,
      state: m.publicPreviewNeeds,
      label: m.publicPreviewReview,
      meta: "kipivo/api · 3 checks",
    },
    {
      id: "running" as const,
      tone: "info" as const,
      state: m.publicPreviewRunning,
      label: m.publicPreviewChecks,
      meta: "kipivo/runner · 00:42",
    },
    {
      id: "done" as const,
      tone: "positive" as const,
      state: m.publicPreviewDone,
      label: m.publicPreviewDoneTitle,
      meta: "main · a8f3c1e",
    },
  ];

  return (
    <figure
      aria-label={copy(m.publicPreviewExample)}
      className="min-w-0 overflow-hidden rounded-panel border border-border bg-card text-card-foreground shadow-card"
    >
      <figcaption className="flex flex-wrap items-center justify-between gap-2 border-b border-sidebar-border bg-sidebar px-4 py-2.5 text-sidebar-foreground sm:px-5">
        <span className="inline-flex items-center gap-2 text-sm font-semibold">
          <img src="/favicon.svg" alt="" className="size-5" />
          Kipivo
        </span>
        <span className="font-mono text-xs text-muted-foreground">
          {copy(m.publicPreviewExample)}
        </span>
      </figcaption>
      <div className="grid min-w-0 md:grid-cols-[minmax(16rem,.66fr)_minmax(0,1.34fr)]">
        <div className="border-b border-sidebar-border bg-sidebar px-3 py-4 text-sidebar-foreground sm:px-4 md:border-e md:border-b-0">
          <h2 className="flex items-center gap-2 px-2 pb-3 text-sm font-semibold">
            <Icon icon={InboxIcon} size={17} aria-hidden />
            {copy(m.publicPreviewInbox)}
          </h2>
          <div role="tablist" aria-label={copy(m.publicPreviewInbox)} className="grid gap-1.5">
            {scenarios.map(({ id, tone, state, label, meta }) => {
              const selected = active === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActive(id)}
                  className={`grid w-full min-w-0 gap-1 rounded-control px-2.5 py-2.5 text-left transition-colors ${
                    selected
                      ? "bg-card text-foreground shadow-xs ring-1 ring-border"
                      : "hover:bg-sidebar-accent/70"
                  }`}
                >
                  <span className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
                    <span className="text-sm font-medium">{copy(label)}</span>
                    <Badge tone={tone} dot>
                      {copy(state)}
                    </Badge>
                  </span>
                  <span className="font-mono text-[0.7rem] text-muted-foreground tabular-nums">
                    {meta}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div role="tabpanel" className="flex min-w-0 flex-col justify-between p-4 sm:p-6">
          {active === "review" ? (
            <>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 pb-4">
                  <h3 className="flex items-center gap-2 text-sm font-semibold">
                    <Icon icon={GitPullRequestIcon} size={18} aria-hidden />
                    {copy(m.publicPreviewReview)}
                  </h3>
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success">
                    <Icon icon={TaskDone01Icon} size={16} aria-hidden />
                    {copy(m.publicPreviewPassed)}
                  </span>
                </div>
                <div className="min-w-0 overflow-hidden rounded-control border border-border bg-background">
                  <div className="flex items-center justify-between border-b border-border px-3 py-2 font-mono text-xs text-muted-foreground">
                    <span>.kipivo.toml</span>
                    <span className="tabular-nums">+1 −1</span>
                  </div>
                  <pre className="overflow-x-auto py-2 font-mono text-[0.72rem] leading-7 sm:text-xs">
                    <code className="block px-3 text-muted-foreground"> [checks]</code>
                    <code className="block bg-destructive/10 px-3 text-destructive">
                      - verify = &quot;bun run lint&quot;
                    </code>
                    <code className="block bg-success-soft px-3 text-success">
                      + verify = &quot;bun run check&quot;
                    </code>
                  </pre>
                </div>
                <p className="mt-3 rounded-control border border-border bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                  {copy(m.publicPreviewComment)}
                </p>
              </div>
              <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                <span className="text-xs text-muted-foreground">
                  {copy(m.publicPreviewReviewHint)}
                </span>
                <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                  <span className="rounded-control border border-border bg-background px-2.5 py-1.5 text-muted-foreground">
                    {copy(m.publicPreviewReject)}
                  </span>
                  <span className="rounded-control border border-border bg-background px-2.5 py-1.5 text-foreground">
                    {copy(m.publicPreviewKeepBranch)}
                  </span>
                  <span className="rounded-control bg-primary px-3 py-1.5 text-primary-foreground">
                    {copy(m.publicPreviewApprove)}
                  </span>
                </div>
              </div>
            </>
          ) : active === "running" ? (
            <div className="grid gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                <h3 className="flex items-center gap-2 text-sm font-semibold">
                  <Icon icon={Clock01Icon} size={18} aria-hidden />
                  {copy(m.publicPreviewChecks)}
                </h3>
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  00:42 · worktree/01a235
                </span>
              </div>
              <ol className="divide-y divide-border rounded-control border border-border bg-background">
                <li className="flex items-center gap-3 px-3.5 py-3 text-xs sm:text-sm">
                  <Icon
                    icon={CheckmarkCircle02Icon}
                    size={16}
                    aria-hidden
                    className="shrink-0 text-success"
                  />
                  <span className="flex-1 text-foreground">
                    {copy(m.publicPreviewStepWorktree)}
                  </span>
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">1.2s</span>
                </li>
                <li className="flex items-center gap-3 px-3.5 py-3 text-xs sm:text-sm">
                  <Icon
                    icon={CheckmarkCircle02Icon}
                    size={16}
                    aria-hidden
                    className="shrink-0 text-success"
                  />
                  <span className="flex-1 text-foreground">{copy(m.publicPreviewStepEdit)}</span>
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                    28.4s
                  </span>
                </li>
                <li className="flex items-center gap-3 bg-info-soft/40 px-3.5 py-3 text-xs sm:text-sm">
                  <span
                    aria-hidden
                    className="size-2 shrink-0 rounded-full bg-info motion-safe:animate-pulse"
                  />
                  <span className="flex-1 font-medium text-foreground">
                    {copy(m.publicPreviewStepChecks)}
                  </span>
                  <span className="font-mono text-xs text-info tabular-nums">12.4s</span>
                </li>
              </ol>
            </div>
          ) : (
            <div className="grid gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                <h3 className="flex items-center gap-2 text-sm font-semibold">
                  <Icon icon={GitMergeIcon} size={18} aria-hidden />
                  {copy(m.publicPreviewDoneTitle)}
                </h3>
                <Badge tone="positive" dot>
                  {copy(m.publicPreviewDone)}
                </Badge>
              </div>
              <div className="grid gap-3 rounded-control border border-border bg-background p-4">
                <p className="text-sm text-foreground">{copy(m.publicPreviewDoneSummary)}</p>
                <div className="flex flex-wrap gap-2 font-mono text-xs text-muted-foreground tabular-nums">
                  <span className="rounded-control bg-success-soft px-2 py-1 text-success">
                    lint · passed
                  </span>
                  <span className="rounded-control bg-success-soft px-2 py-1 text-success">
                    typecheck · passed
                  </span>
                  <span className="rounded-control bg-success-soft px-2 py-1 text-success">
                    test · passed
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </figure>
  );
}
