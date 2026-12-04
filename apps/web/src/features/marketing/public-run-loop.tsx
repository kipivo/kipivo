import * as m from "@kipivo/i18n/messages";
import type { Locale } from "@kipivo/i18n/runtime";
import { Badge } from "@kipivo/ui";
import { GitPullRequestIcon, Icon } from "@kipivo/ui/icons";
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ArtifactCard, LoopPill, StepCard } from "./public-run-loop-cards";
import {
  buildPublicRunLoopData,
  type PublicLoopBack,
  type PublicLoopStepId,
} from "./public-run-loop-data";

function arcPath(loop: PublicLoopBack) {
  const r = 8;
  const startY = 4;
  return `M ${loop.fromX} ${startY} V ${loop.arcY - r} Q ${loop.fromX} ${loop.arcY} ${loop.fromX - r} ${loop.arcY} H ${loop.toX + r} Q ${loop.toX} ${loop.arcY} ${loop.toX} ${loop.arcY - r} V ${startY + 6}`;
}

function arrowHead(x: number) {
  return `M ${x - 4.5} 11 L ${x} 4 L ${x + 4.5} 11 Z`;
}

export function PublicRunLoop({ locale }: { locale: Locale }) {
  const copy = (message: typeof m.publicLoopLabel) => message({}, { locale });
  const { steps, loops, artifacts } = useMemo(() => buildPublicRunLoopData(locale), [locale]);
  const [hover, setHover] = useState<{ step?: PublicLoopStepId; loop?: string } | null>(null);
  const stepRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const stepById = useMemo(() => new Map(steps.map((step) => [step.id, step])), [steps]);
  const activeLoop = hover?.loop ? loops.find((loop) => loop.id === hover.loop) : undefined;
  const focused = Boolean(hover?.step || activeLoop);

  const isLoopLit = (loop: PublicLoopBack) =>
    hover?.step
      ? loop.from === hover.step || loop.to === hover.step
      : activeLoop
        ? loop.id === activeLoop.id
        : false;

  const isStepHighlighted = (stepId: PublicLoopStepId) =>
    activeLoop ? stepId === activeLoop.from || stepId === activeLoop.to : false;

  const isArtifactHighlighted = (stepId: PublicLoopStepId) =>
    hover?.step
      ? stepId === hover.step
      : activeLoop
        ? stepId === activeLoop.from || stepId === activeLoop.to
        : false;

  const handleStepKeyDown = (event: KeyboardEvent, index: number) => {
    const next = {
      ArrowRight: index + 1,
      ArrowDown: index + 1,
      ArrowLeft: index - 1,
      ArrowUp: index - 1,
      Home: 0,
      End: steps.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    stepRefs.current[Math.max(0, Math.min(steps.length - 1, next))]?.focus();
  };

  return (
    <figure
      aria-label={copy(m.publicLoopLabel)}
      className="min-w-0 overflow-hidden rounded-panel border border-border bg-card text-card-foreground shadow-card"
    >
      <figcaption className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-sidebar-border bg-sidebar px-4 py-3 text-sidebar-foreground sm:px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-xs font-semibold text-foreground sm:text-sm">
            <Icon
              icon={GitPullRequestIcon}
              size={15}
              aria-hidden
              className="shrink-0 text-accent-foreground"
            />
            <span className="truncate">{copy(m.publicLoopTitle)}</span>
          </span>
          <span className="font-mono text-xs text-muted-foreground">{copy(m.publicLoopRepo)}</span>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className="font-mono text-muted-foreground tabular-nums">
            {m.publicLoopIteration({ count: 3 }, { locale })} · 1m 18s
          </span>
          <Badge tone="info" pulse>
            {copy(m.publicLoopStatusActive)}
          </Badge>
        </div>
      </figcaption>

      <div className="grid gap-5 p-4 sm:p-6">
        <div className="min-w-0">
          <div className="grid gap-3 md:grid-cols-4 md:gap-4">
            {steps.map((step, index) => (
              <StepCard
                key={step.id}
                step={step}
                index={index}
                total={steps.length}
                locale={locale}
                highlighted={isStepHighlighted(step.id)}
                relatedLoops={loops.filter((loop) => loop.from === step.id || loop.to === step.id)}
                stepById={stepById}
                buttonRef={(node) => {
                  stepRefs.current[index] = node;
                }}
                onHover={(inside) => setHover(inside ? { step: step.id } : null)}
                onKeyDown={(event) => handleStepKeyDown(event, index)}
              />
            ))}
          </div>

          <div className="relative mt-1 hidden h-26 md:block">
            <svg
              viewBox="0 0 1000 104"
              preserveAspectRatio="none"
              aria-hidden
              className="pointer-events-none absolute inset-0 size-full overflow-visible"
            >
              {loops.map((loop) => {
                const lit = isLoopLit(loop);
                return (
                  <g
                    key={loop.id}
                    className={`transition-opacity duration-200 ${
                      focused && !lit ? "opacity-30" : "opacity-100"
                    } ${lit ? "text-accent-foreground" : "text-muted-foreground/70"}`}
                  >
                    <path
                      d={arcPath(loop)}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={lit ? 2 : 1.5}
                      vectorEffect="non-scaling-stroke"
                    />
                    <path d={arrowHead(loop.toX)} fill="currentColor" />
                  </g>
                );
              })}
            </svg>
            {loops.map((loop) => (
              <LoopPill
                key={loop.id}
                loop={loop}
                locale={locale}
                stepById={stepById}
                lit={isLoopLit(loop)}
                dim={focused && !isLoopLit(loop)}
                positioned
                onHover={(inside) => setHover(inside ? { loop: loop.id } : null)}
              />
            ))}
          </div>

          <div className="mt-3 flex flex-wrap gap-2 md:hidden">
            {loops.map((loop) => (
              <LoopPill
                key={loop.id}
                loop={loop}
                locale={locale}
                stepById={stepById}
                lit={isLoopLit(loop)}
                dim={focused && !isLoopLit(loop)}
                positioned={false}
                onHover={(inside) => setHover(inside ? { loop: loop.id } : null)}
              />
            ))}
          </div>
        </div>

        <div className="grid gap-3 border-t border-border pt-4">
          <div className="flex items-center justify-between text-xs font-semibold text-muted-foreground">
            <span>{copy(m.publicLoopArtifacts)}</span>
            <span className="font-mono tabular-nums">{artifacts.length}</span>
          </div>
          <ul className="grid gap-3 md:grid-cols-3">
            {artifacts.map((artifact) => (
              <ArtifactCard
                key={artifact.id}
                artifact={artifact}
                stepLabel={stepById.get(artifact.step)?.label ?? artifact.step}
                locale={locale}
                highlighted={isArtifactHighlighted(artifact.step)}
              />
            ))}
          </ul>
        </div>
      </div>
    </figure>
  );
}
