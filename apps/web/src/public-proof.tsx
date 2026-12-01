import * as m from "@kipivo/i18n/messages";
import type { Locale } from "@kipivo/i18n/runtime";
import { Badge } from "@kipivo/ui";

export function PublicProof({ locale }: { locale: Locale }) {
  const copy = (message: typeof m.publicDocsTitle) => message({}, { locale });
  return (
    <section
      aria-label={copy(m.publicPreviewExample)}
      className="min-w-0 rounded-panel bg-raised p-3 sm:p-5"
    >
      <div className="min-w-0 overflow-hidden rounded-panel border border-line bg-panel shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <span className="text-sm font-semibold">{copy(m.publicPreviewInbox)}</span>
          <span className="text-xs text-muted-foreground">{copy(m.publicPreviewExample)}</span>
        </div>
        <div className="grid min-w-0 divide-line sm:grid-cols-[minmax(0,.85fr)_minmax(0,1.15fr)] sm:divide-x">
          <ul className="divide-y divide-line">
            {(
              [
                ["warning", m.publicPreviewNeeds, m.publicPreviewReview],
                ["info", m.publicPreviewRunning, m.publicPreviewChecks],
                ["positive", m.publicPreviewDone, m.publicPreviewDoneTitle],
              ] as const
            ).map(([tone, state, label]) => (
              <li key={state.name} className="grid gap-2 px-4 py-3">
                <Badge className="w-fit" tone={tone} dot>
                  {copy(state)}
                </Badge>
                <span className="text-sm text-ink">{copy(label)}</span>
              </li>
            ))}
          </ul>
          <div className="min-w-0 border-t border-line p-4 sm:border-t-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-xs text-ink">checks.toml</span>
              <Badge tone="positive">{copy(m.publicPreviewPassed)}</Badge>
            </div>
            <div className="mt-4 grid overflow-hidden rounded-control bg-raised font-mono text-xs leading-7">
              <code className="block px-3 text-muted-foreground">[checks]</code>
              <code className="block bg-danger-soft px-3 text-danger">
                − test = &quot;test&quot;
              </code>
              <code className="block bg-positive-soft px-3 text-positive">
                + test = &quot;bun test&quot;
              </code>
            </div>
            <p className="mt-3 text-xs text-muted-foreground">{copy(m.publicPreviewReviewHint)}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
