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
  const total = Math.max(
    1,
    stages.reduce((sum, stage) => sum + stage.durationMs, 0),
  );
  let elapsed = 0;
  const waterfall = stages.map((stage) => {
    const offset = (elapsed / total) * 100;
    elapsed += stage.durationMs;
    return { ...stage, offset };
  });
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
    <section className="grid gap-3 rounded-panel border border-line bg-panel p-3">
      <h3 className="text-xs font-semibold text-muted-foreground">{t("timeline.timings")}</h3>
      <dl className="grid gap-2">
        {waterfall.map(({ name, durationMs, ok, offset }, index) => (
          <div
            key={index}
            className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(3rem,auto)] items-center gap-2 text-xs"
          >
            <dt className="wrap-anywhere">{name}</dt>
            <div className="flex h-2 min-w-0 items-center rounded-full bg-raised" aria-hidden>
              <meter
                min={0}
                max={Math.max(1, durationMs)}
                value={durationMs}
                style={{ marginInlineStart: `${offset}%`, width: `${(durationMs / total) * 100}%` }}
                className={`h-2 min-w-0 rounded-full [appearance:none] [&::-webkit-meter-bar]:border-0 [&::-webkit-meter-bar]:bg-transparent [&::-webkit-meter-optimum-value]:rounded-full ${ok ? "[&::-webkit-meter-optimum-value]:bg-info" : "[&::-webkit-meter-optimum-value]:bg-danger"}`}
              />
            </div>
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
