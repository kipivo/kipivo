import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";

export type WorkspaceRoutine = RpcOutput["routines"]["listWorkspace"]["routines"][number];
export type WorkspaceRoutineReport = RpcOutput["routines"]["listWorkspace"]["reports"][number];

function RoutineTimestamp({ value, timeZone }: { value: string; timeZone: string }) {
  const { locale } = useLocale();
  const formatted = (() => {
    try {
      return new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone,
      }).format(new Date(value));
    } catch {
      return new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(value));
    }
  })();
  return (
    <time dateTime={value} className="tabular-nums">
      {formatted}
    </time>
  );
}

export function RoutineScheduleSummary({ routine }: { routine: WorkspaceRoutine }) {
  const { t } = useLocale();
  if (!routine.nextRunAt && !routine.lastRunAt && !routine.endsAt) return null;

  return (
    <dl className="grid gap-3 rounded-control border border-border bg-muted/30 px-4 py-3 text-xs sm:grid-cols-3">
      {routine.nextRunAt && (
        <div>
          <dt className="text-muted-foreground">{t(m.routineNextRun)}</dt>
          <dd className="mt-0.5 font-medium text-foreground">
            <RoutineTimestamp value={routine.nextRunAt} timeZone={routine.timezone} />
          </dd>
        </div>
      )}
      {routine.lastRunAt && (
        <div>
          <dt className="text-muted-foreground">{t(m.routineLastRun)}</dt>
          <dd className="mt-0.5 font-medium text-foreground">
            <RoutineTimestamp value={routine.lastRunAt} timeZone={routine.timezone} />
          </dd>
        </div>
      )}
      {routine.endsAt && (
        <div>
          <dt className="text-muted-foreground">{t(m.routineEnds)}</dt>
          <dd className="mt-0.5 font-medium text-foreground">
            <RoutineTimestamp value={routine.endsAt} timeZone={routine.timezone} />
          </dd>
        </div>
      )}
    </dl>
  );
}

export function RoutineRecentReports({
  routine,
  reports,
}: {
  routine: WorkspaceRoutine;
  reports: readonly WorkspaceRoutineReport[];
}) {
  const { t } = useLocale();
  const botReports = reports.filter((report) => report.botId === routine.botId);
  if (botReports.length === 0) return null;

  return (
    <section className="grid gap-2.5 border-t border-border pt-5">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {t(m.routinesBotRecentReports, { name: routine.botName })}
      </h3>
      <ul role="list" className="grid gap-2">
        {botReports.slice(0, 5).map((report) => (
          <li
            key={report.id}
            className="rounded-control border border-border bg-card px-3.5 py-2.5 text-sm"
          >
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{report.botName}</span>
              <RoutineTimestamp value={report.createdAt} timeZone={routine.timezone} />
            </div>
            <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
              {report.summary}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
