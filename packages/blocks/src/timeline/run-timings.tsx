import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
import { TraceBar } from "@kipivo/ui/components/agent";

type Timings = NonNullable<RpcOutput["runs"]["get"]["timings"]>;

const phases = [
  ["queuedMs", m.timelineQueuedTime],
  ["worktreeMs", m.timelineWorktreeTime],
  ["executorMs", m.timelineExecutorTime],
] as const satisfies readonly [keyof Timings, typeof m.timelineQueuedTime][];

export function RunTimings({ timings }: { timings: Timings }) {
  const { locale, t } = useLocale();
  const stages: { name: string; durationMs: number; ok: boolean }[] = phases.flatMap(
    ([field, label]) =>
      timings[field] === undefined
        ? []
        : [{ name: t(label), durationMs: timings[field], ok: true }],
  );
  stages.push(...(timings.checks ?? []));
  if (timings.mergeMs !== undefined)
    stages.push({
      name: t(m.timelineMergeTime),
      durationMs: timings.mergeMs,
      ok: true,
    });
  if (!stages.length) return null;
  const total = Math.max(
    1,
    stages.reduce((sum, stage) => sum + stage.durationMs, 0),
  );
  let elapsed = 0;
  const waterfall = [];
  for (const stage of stages) {
    waterfall.push({ ...stage, offset: (elapsed / total) * 100 });
    elapsed += stage.durationMs;
  }
  const formatDuration = (unit: "millisecond" | "second") =>
    new Intl.NumberFormat(locale, {
      maximumFractionDigits: 2,
      style: "unit",
      unit,
      unitDisplay: "short",
    });
  const ms = formatDuration("millisecond");
  const seconds = formatDuration("second");
  const totalFormatted = total < 1000 ? ms.format(total) : seconds.format(total / 1000);
  return (
    <section className="grid gap-3 rounded-panel border border-border bg-card p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-muted-foreground">{t(m.timelineTimings)}</h3>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {t(m.timelineTotalTime)} · {totalFormatted}
        </span>
      </div>
      <dl className="grid gap-2">
        {waterfall.map(({ name, durationMs, ok, offset }, index) => (
          <div
            key={index}
            className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(3rem,auto)] items-center gap-2 text-xs"
          >
            <dt className="wrap-anywhere">{name}</dt>
            <TraceBar
              offset={offset}
              width={(durationMs / total) * 100}
              duration={durationMs}
              failed={!ok}
            />
            <dd
              className={`font-mono text-right tabular-nums ${ok ? "text-muted-foreground" : "text-destructive"}`}
            >
              {durationMs < 1000 ? ms.format(durationMs) : seconds.format(durationMs / 1000)}
              {!ok && <span className="sr-only"> {t(m.checkFailed)}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
