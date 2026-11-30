import type { RpcOutput } from "@kipivo/protocol";
import type { MessageKey } from "@kipivo/i18n/copy";
import { useMessages } from "../shared";

type Timings = NonNullable<RpcOutput["runs"]["get"]["timings"]>;

const phases = [
  ["queuedMs", "timeline.queuedTime"],
  ["worktreeMs", "timeline.worktreeTime"],
  ["executorMs", "timeline.executorTime"],
] as const satisfies readonly [keyof Timings, MessageKey][];

export function RunTimings({ timings }: { timings: Timings }) {
  const { t, locale } = useMessages();
  const stages: { name: string; durationMs: number; ok: boolean }[] = phases.flatMap(
    ([field, label]) =>
      timings[field] === undefined
        ? []
        : [{ name: t(label), durationMs: timings[field], ok: true }],
  );
  stages.push(...(timings.checks ?? []));
  if (timings.mergeMs !== undefined)
    stages.push({ name: t("timeline.mergeTime"), durationMs: timings.mergeMs, ok: true });
  if (!stages.length) return null;
  const max = Math.max(1, ...stages.map(({ durationMs }) => durationMs));
  const formatDuration = (unit: "millisecond" | "second") =>
    new Intl.NumberFormat(locale, {
      maximumFractionDigits: 2,
      style: "unit",
      unit,
      unitDisplay: "short",
    });
  const ms = formatDuration("millisecond");
  const seconds = formatDuration("second");
  return (
    <section className="grid gap-2 border-b border-line pb-3">
      <h3 className="text-xs font-semibold text-muted-foreground">{t("timeline.timings")}</h3>
      <dl className="grid gap-1">
        {stages.map(({ name, durationMs, ok }, index) => (
          <div
            key={index}
            className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2 text-xs"
          >
            <dt className="wrap-anywhere">{name}</dt>
            <meter
              min={0}
              max={max}
              value={durationMs}
              aria-hidden="true"
              className={`h-2 w-full ${ok ? "accent-primary" : "accent-danger"}`}
            />
            <dd
              className={`font-mono text-right tabular-nums ${ok ? "text-muted-foreground" : "text-danger"}`}
            >
              {durationMs < 1000 ? ms.format(durationMs) : seconds.format(durationMs / 1000)}
              {!ok && <span className="sr-only"> {t("check.failed")}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
