import * as m from "@kipivo/i18n/messages";
import type { Locale } from "@kipivo/i18n/runtime";
import { Badge } from "@kipivo/ui";
import { GitPullRequestIcon, Icon, InboxIcon, TaskDone01Icon } from "@kipivo/ui/icons";

export function PublicProof({ locale }: { locale: Locale }) {
  const copy = (message: typeof m.publicDocsTitle) => message({}, { locale });
  const examples = [
    ["warning", m.publicPreviewNeeds, m.publicPreviewReview],
    ["info", m.publicPreviewRunning, m.publicPreviewChecks],
    ["positive", m.publicPreviewDone, m.publicPreviewDoneTitle],
  ] as const;
  return (
    <figure
      aria-label={copy(m.publicPreviewExample)}
      className="min-w-0 overflow-hidden rounded-panel border border-border bg-card text-card-foreground"
    >
      <figcaption className="flex flex-wrap items-center justify-between gap-2 border-b border-sidebar-border bg-sidebar px-4 py-2.5 text-sidebar-foreground sm:px-5">
        <span className="inline-flex items-center gap-2 text-sm font-semibold">
          <img src="/favicon.svg" alt="" className="size-5" />
          Kipivo
        </span>
        <span className="text-xs text-muted-foreground">{copy(m.publicPreviewExample)}</span>
      </figcaption>
      <div className="grid min-w-0 md:grid-cols-[minmax(15rem,.68fr)_minmax(0,1.32fr)]">
        <div className="border-b border-sidebar-border bg-sidebar px-3 py-4 text-sidebar-foreground sm:px-5 md:border-e md:border-b-0">
          <h2 className="flex items-center gap-2 px-2 pb-3 text-sm font-semibold">
            <Icon icon={InboxIcon} size={17} aria-hidden />
            {copy(m.publicPreviewInbox)}
          </h2>
          <ul className="grid gap-1.5">
            {examples.map(([tone, state, label], index) => (
              <li
                key={state.name}
                className={`flex min-w-0 flex-wrap items-center justify-between gap-1.5 rounded-control px-2.5 py-2.5 ${index === 0 ? "bg-sidebar-accent text-sidebar-accent-foreground" : ""}`}
              >
                <span className="text-sm font-medium">{copy(label)}</span>
                <Badge tone={tone} dot>
                  {copy(state)}
                </Badge>
              </li>
            ))}
          </ul>
        </div>
        <div className="min-w-0 p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 pb-4">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <Icon icon={GitPullRequestIcon} size={18} aria-hidden />
              {copy(m.publicPreviewReview)}
            </h2>
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success">
              <Icon icon={TaskDone01Icon} size={16} aria-hidden />
              {copy(m.publicPreviewPassed)}
            </span>
          </div>
          <div className="min-w-0 overflow-hidden rounded-control border border-border bg-background">
            <div className="border-b border-border px-3 py-2 font-mono text-xs text-muted-foreground">
              .kipivo.toml
            </div>
            <pre className="overflow-x-auto py-2 font-mono text-[0.7rem] leading-7 sm:text-xs">
              <code className="block px-3 text-muted-foreground"> [checks]</code>
              <code className="block bg-destructive/10 px-3 text-destructive">
                - verify = &quot;bun run lint&quot;
              </code>
              <code className="block bg-success-soft px-3 text-success">
                + verify = &quot;bun run check&quot;
              </code>
            </pre>
          </div>
          <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
            {copy(m.publicPreviewReviewHint)}
          </p>
        </div>
      </div>
    </figure>
  );
}
