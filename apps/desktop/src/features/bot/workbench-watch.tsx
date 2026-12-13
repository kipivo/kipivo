import { Button } from "@kipivo/ui/web";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { WorkbenchProps } from "./use-workbench-events";
import type { BotDesk } from "@kipivo/protocol/domain";

export function WorkbenchWatch({
  activity,
  bot,
  bots,
  onOpen,
}: {
  activity: Pick<WorkbenchProps["activity"], "daily" | "watch" | "setWatch" | "projects" | "ack">;
  bot: string;
  bots: BotDesk["bots"];
  onOpen: WorkbenchProps["onOpen"];
}) {
  const t = useTranslations();
  return (
    <section className="space-y-2">
      <details className="rounded-lg border border-border p-3 text-xs">
        <summary className="cursor-pointer font-medium">
          {t("preview.daily")} · {activity.daily.time || t("preview.off")}
        </summary>
        <p className="my-2">{activity.daily.brief}</p>
        <p className="my-2 text-muted-foreground">{t("preview.dailyHelp")}</p>
        <label className="inline-flex items-center gap-2">
          <input
            type="checkbox"
            checked={!!activity.daily.time}
            onChange={(e) => void activity.daily.enable(e.target.checked ? "18:00" : "")}
          />
          {t("preview.notify")}
        </label>
        {activity.daily.time && (
          <input
            type="time"
            className="ml-2 border border-border rounded p-1"
            aria-label={t("preview.daily")}
            value={activity.daily.time}
            onChange={(e) => {
              if (e.target.value) void activity.daily.enable(e.target.value);
            }}
          />
        )}
        {activity.daily.failed && <p role="alert">{t("preview.noticeError")}</p>}
        <p className="my-2 font-medium">{t("preview.muted")}</p>
        {bots.flatMap((b) =>
          b.folders
            .filter((f) => f.valid)
            .map((f) => (
              <label className="flex items-center gap-2 py-1" key={f.id}>
                <input
                  type="checkbox"
                  checked={activity.daily.muted.includes(f.id)}
                  onChange={() => activity.daily.toggle(f.id)}
                />
                {b.name} / {f.name}
              </label>
            )),
        )}
      </details>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={activity.watch}
          onChange={(e) => activity.setWatch(e.target.checked)}
        />
        {t("desk.watch")}
      </label>
      {activity.watch && <p className="text-xs text-muted-foreground">{t("desk.watchHelp")}</p>}
      {activity.watch &&
        activity.projects
          .filter((item) => !bot || item.botId === bot)
          .map((item) => (
            <div
              key={item.key}
              className="flex items-center gap-2 rounded-md bg-muted/40 px-3 py-2"
            >
              <span className="min-w-0 flex-1 truncate">
                {item.name} ·{" "}
                {item.revision
                  ? t(item.source === "git" ? "desk.headChanged" : "desk.folderChanged")
                  : t("desk.unreadable")}
              </span>
              {item.revision && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => activity.ack(item.key, item.revision!)}
                >
                  {t("desk.ack")}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  onOpen({
                    id: crypto.randomUUID(),
                    workspaceId: item.workspaceId,
                    botId: item.botId,
                    projectId: item.id,
                    tab: "folders",
                  })
                }
              >
                {t("bot.folders")}
              </Button>
            </div>
          ))}
    </section>
  );
}
