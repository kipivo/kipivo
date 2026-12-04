import * as m from "@kipivo/i18n/messages";
import type { Locale } from "@kipivo/i18n/runtime";
import {
  Badge,
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@kipivo/ui";
import {
  ArrowRight02Icon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
  CommandLineIcon,
  GitBranchIcon,
  Icon,
  Shield01Icon,
  TaskDone01Icon,
} from "@kipivo/ui/icons";
import type { KeyboardEvent } from "react";
import type {
  PublicLoopArtifact,
  PublicLoopBack,
  PublicLoopStep,
  PublicLoopStepId,
} from "./public-run-loop-data";

const stepIcons: Record<PublicLoopStepId, typeof GitBranchIcon> = {
  plan: TaskDone01Icon,
  worktree: GitBranchIcon,
  checks: CommandLineIcon,
  review: Shield01Icon,
};

const artifactLineClass: Record<
  NonNullable<PublicLoopArtifact["lines"][number]["tone"]>,
  string
> = {
  add: "bg-success-soft/75 text-success",
  remove: "bg-destructive/10 text-destructive",
  ok: "text-success",
  muted: "text-muted-foreground",
};

export function StepCard({
  step,
  index,
  total,
  locale,
  highlighted,
  relatedLoops,
  stepById,
  buttonRef,
  onHover,
  onKeyDown,
}: {
  step: PublicLoopStep;
  index: number;
  total: number;
  locale: Locale;
  highlighted: boolean;
  relatedLoops: readonly PublicLoopBack[];
  stepById: ReadonlyMap<PublicLoopStepId, PublicLoopStep>;
  buttonRef: (node: HTMLButtonElement | null) => void;
  onHover: (inside: boolean) => void;
  onKeyDown: (event: KeyboardEvent) => void;
}) {
  const copy = (message: typeof m.publicLoopLabel) => message({}, { locale });
  const running = step.status === "running";
  const StepIcon = stepIcons[step.id];

  return (
    <div className="relative min-w-0">
      {index < total - 1 && (
        <span
          aria-hidden
          className="pointer-events-none absolute top-1/2 -right-3.5 hidden -translate-y-1/2 text-muted-foreground/60 md:block"
        >
          <Icon icon={ArrowRight02Icon} size={13} />
        </span>
      )}
      <Popover>
        <PopoverTrigger
          render={
            <button
              ref={buttonRef}
              type="button"
              onPointerEnter={() => onHover(true)}
              onPointerLeave={() => onHover(false)}
              onFocus={() => onHover(true)}
              onBlur={() => onHover(false)}
              onKeyDown={onKeyDown}
              className={`relative grid w-full min-w-0 cursor-pointer gap-1.5 rounded-panel border p-3 text-left transition-[border-color,background-color,box-shadow] duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
                highlighted
                  ? "border-accent-foreground/50 bg-accent/35 shadow-xs"
                  : running
                    ? "border-info/45 bg-info-soft/30 shadow-xs"
                    : "border-border bg-background/70 hover:border-input hover:bg-background"
              }`}
            >
              <div className="flex min-w-0 items-center justify-between gap-2">
                <span className="inline-flex min-w-0 items-center gap-1.5 text-sm font-semibold text-foreground">
                  <Icon
                    icon={StepIcon}
                    size={15}
                    aria-hidden
                    className={running ? "shrink-0 text-info" : "shrink-0 text-muted-foreground"}
                  />
                  <span className="truncate">{step.label}</span>
                </span>
                {running ? (
                  <span
                    aria-hidden
                    className="size-2 shrink-0 rounded-full bg-info motion-safe:animate-status-pulse"
                  />
                ) : (
                  <Icon
                    icon={CheckmarkCircle02Icon}
                    size={14}
                    aria-hidden
                    className="shrink-0 text-success"
                  />
                )}
              </div>
              <p className="line-clamp-2 min-h-8 text-xs leading-relaxed text-muted-foreground">
                {step.summary}
              </p>
              <div className="flex items-center justify-between gap-2 pt-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                <span className="truncate">{step.executor}</span>
                <span className="shrink-0">{step.duration}</span>
              </div>
              {running && (
                <span
                  aria-hidden
                  className="mt-0.5 block h-1 w-full overflow-hidden rounded-full bg-info/15"
                >
                  <span className="block h-full w-4/5 rounded-full bg-info" />
                </span>
              )}
            </button>
          }
        />
        <PopoverContent className="w-72 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <Badge tone={running ? "info" : "positive"} dot={running} pulse={running}>
              {copy(running ? m.publicLoopStatusRunning : m.publicLoopStatusDone)}
            </Badge>
            <PopoverClose
              aria-label={copy(m.publicLoopDetailClose)}
              className="grid size-6 cursor-pointer place-items-center rounded-control text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              <Icon icon={Cancel01Icon} size={13} aria-hidden />
            </PopoverClose>
          </div>
          <PopoverTitle className="mt-2 text-sm font-semibold text-foreground">
            {step.label}
          </PopoverTitle>
          <PopoverDescription className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {step.summary}
          </PopoverDescription>
          <dl className="mt-3 grid grid-cols-3 gap-2 border-t border-border pt-2.5 text-xs">
            <div>
              <dt className="text-muted-foreground">{copy(m.publicLoopDetailTime)}</dt>
              <dd className="font-mono font-medium tabular-nums">{step.duration}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{copy(m.publicLoopDetailRuns)}</dt>
              <dd className="font-mono font-medium tabular-nums">{step.runs}×</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{copy(m.publicLoopDetailExecutor)}</dt>
              <dd className="truncate font-mono font-medium">{step.executor}</dd>
            </div>
          </dl>
          {relatedLoops.length > 0 && (
            <ul className="mt-2.5 grid gap-1.5 border-t border-border pt-2.5 text-xs">
              {relatedLoops.map((loop) => (
                <li
                  key={loop.id}
                  className="flex items-center justify-between gap-2 text-muted-foreground"
                >
                  <span className="truncate">
                    {stepById.get(loop.from)?.label} → {stepById.get(loop.to)?.label}
                  </span>
                  <span className="font-mono font-medium text-foreground tabular-nums">
                    {loop.count}×
                  </span>
                </li>
              ))}
            </ul>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}

export function LoopPill({
  loop,
  locale,
  stepById,
  lit,
  dim,
  positioned,
  onHover,
}: {
  loop: PublicLoopBack;
  locale: Locale;
  stepById: ReadonlyMap<PublicLoopStepId, PublicLoopStep>;
  lit: boolean;
  dim: boolean;
  positioned: boolean;
  onHover: (inside: boolean) => void;
}) {
  const copy = (message: typeof m.publicLoopLabel) => message({}, { locale });
  const fromLabel = stepById.get(loop.from)?.label ?? loop.from;
  const toLabel = stepById.get(loop.to)?.label ?? loop.to;

  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            onPointerEnter={() => onHover(true)}
            onPointerLeave={() => onHover(false)}
            onFocus={() => onHover(true)}
            onBlur={() => onHover(false)}
            style={
              positioned
                ? { left: `${loop.pillLeftPercent}%`, top: `${(loop.arcY / 104) * 100}%` }
                : undefined
            }
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium shadow-xs transition-[border-color,color,opacity] duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
              positioned ? "absolute -translate-x-1/2 -translate-y-1/2" : ""
            } ${
              lit
                ? "border-accent-foreground/40 bg-accent text-accent-foreground"
                : "border-border bg-card text-muted-foreground hover:border-input hover:text-foreground"
            } ${dim ? "opacity-35" : "opacity-100"}`}
          >
            {!positioned && (
              <span className="text-muted-foreground">
                {fromLabel} → {toLabel} ·
              </span>
            )}
            <span>{loop.label}</span>
            <span className="font-mono font-semibold text-foreground tabular-nums">
              {loop.count}×
            </span>
          </button>
        }
      />
      <PopoverContent className="w-72 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <Badge tone="warning">{copy(m.publicLoopReturnedLabel)}</Badge>
          <PopoverClose
            aria-label={copy(m.publicLoopDetailClose)}
            className="grid size-6 cursor-pointer place-items-center rounded-control text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Icon icon={Cancel01Icon} size={13} aria-hidden />
          </PopoverClose>
        </div>
        <PopoverTitle className="mt-2 text-sm font-semibold text-foreground">
          {loop.label}
        </PopoverTitle>
        <p className="mt-1 text-xs font-medium text-muted-foreground">
          {fromLabel} → {toLabel} ·{" "}
          <span className="font-mono tabular-nums">
            {m.publicLoopRunsCount({ count: loop.count }, { locale })}
          </span>
        </p>
        <PopoverDescription className="mt-2.5 border-t border-border pt-2.5 text-xs leading-relaxed text-foreground">
          <span className="me-1.5 font-mono text-muted-foreground">#1</span>
          {loop.reason}
        </PopoverDescription>
      </PopoverContent>
    </Popover>
  );
}

export function ArtifactCard({
  artifact,
  stepLabel,
  locale,
  highlighted,
}: {
  artifact: PublicLoopArtifact;
  stepLabel: string;
  locale: Locale;
  highlighted: boolean;
}) {
  const copy = (message: typeof m.publicLoopLabel) => message({}, { locale });
  return (
    <li className="min-w-0">
      <Popover>
        <PopoverTrigger
          render={
            <button
              type="button"
              className={`grid w-full min-w-0 cursor-pointer gap-2 rounded-control border p-2.5 text-left transition-[border-color,background-color,box-shadow] duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
                highlighted
                  ? "border-accent-foreground/45 bg-card shadow-xs"
                  : "border-border bg-background/60 hover:border-input hover:bg-background"
              }`}
            >
              <div className="grid gap-0.5 overflow-hidden rounded-[6px] border border-border/80 bg-card p-2 font-mono text-[10px] leading-4">
                {artifact.lines.map((line, index) => (
                  <span
                    key={index}
                    className={`block truncate rounded-[3px] px-1 ${line.tone ? artifactLineClass[line.tone] : "text-muted-foreground"}`}
                  >
                    {line.text}
                  </span>
                ))}
              </div>
              <div className="flex min-w-0 items-center justify-between gap-2 px-0.5">
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-foreground">{artifact.title}</p>
                  <p className="truncate text-[11px] text-muted-foreground">
                    {artifact.kindLabel} · {stepLabel}
                  </p>
                </div>
                <Badge tone="positive">{copy(m.publicLoopArtifactPass)}</Badge>
              </div>
            </button>
          }
        />
        <PopoverContent className="w-80 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Badge tone="neutral">{artifact.kindLabel}</Badge>
              <Badge tone="positive">{copy(m.publicLoopArtifactPass)}</Badge>
            </div>
            <PopoverClose
              aria-label={copy(m.publicLoopDetailClose)}
              className="grid size-6 cursor-pointer place-items-center rounded-control text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              <Icon icon={Cancel01Icon} size={13} aria-hidden />
            </PopoverClose>
          </div>
          <PopoverTitle className="mt-2 font-mono text-xs font-semibold text-foreground">
            {artifact.title}
          </PopoverTitle>
          <PopoverDescription className="mt-0.5 font-mono text-[11px] text-muted-foreground">
            {stepLabel} · {artifact.meta}
          </PopoverDescription>
          <pre
            tabIndex={0}
            className="mt-2.5 grid gap-0.5 overflow-x-auto rounded-control border border-border bg-background p-2 font-mono text-[11px] leading-5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {artifact.lines.map((line, index) => (
              <code
                key={index}
                className={`block rounded-[3px] px-1.5 whitespace-pre-wrap wrap-anywhere ${line.tone ? artifactLineClass[line.tone] : "text-muted-foreground"}`}
              >
                {line.text}
              </code>
            ))}
          </pre>
        </PopoverContent>
      </Popover>
    </li>
  );
}
