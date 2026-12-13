import { Alert, Badge, Button, Card, CardContent, Checkbox, Switch } from "@kipivo/ui/web";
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
  const changed = activity.watch
    ? activity.projects.filter((item) => !bot || item.botId === bot)
    : [];

  return (
    <Card>
      <CardContent className="space-y-3.5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Switch
            size="sm"
            checked={activity.watch}
            label={t("desk.watch")}
            description={activity.watch ? t("desk.watchHelp") : undefined}
            onChange={(e) => activity.setWatch(e.target.checked)}
          />
          <Badge size="sm" tone={activity.daily.time ? "info" : "neutral"}>
            {t("preview.daily")} · {activity.daily.time || t("preview.off")}
          </Badge>
        </div>

        {changed.length > 0 && (
          <div className="space-y-2 border-t border-border/70 pt-3">
            {changed.map((item) => (
              <div
                key={item.key}
                className="flex flex-wrap items-center gap-2 rounded-control border border-border bg-background px-3 py-2 text-xs"
              >
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                  {item.name} ·{" "}
                  <span className="font-normal text-muted-foreground">
                    {item.revision
                      ? t(item.source === "git" ? "desk.headChanged" : "desk.folderChanged")
                      : t("desk.unreadable")}
                  </span>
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
          </div>
        )}

        <details className="border-t border-border/70 pt-3 text-xs">
          <summary className="cursor-pointer font-medium text-muted-foreground transition-colors hover:text-foreground">
            {t("preview.daily")} · {activity.daily.time || t("preview.off")}
          </summary>
          <div className="mt-3 space-y-2.5 text-sm">
            {activity.daily.brief && <p className="text-foreground">{activity.daily.brief}</p>}
            <p className="text-xs text-muted-foreground">{t("preview.dailyHelp")}</p>
            <div className="flex flex-wrap items-center gap-3">
              <Switch
                size="sm"
                checked={!!activity.daily.time}
                label={t("preview.notify")}
                onChange={(e) => void activity.daily.enable(e.target.checked ? "18:00" : "")}
              />
              {activity.daily.time && (
                <input
                  type="time"
                  className="rounded-control border border-input bg-background px-2 py-1 text-xs text-foreground"
                  aria-label={t("preview.daily")}
                  value={activity.daily.time}
                  onChange={(e) => {
                    if (e.target.value) void activity.daily.enable(e.target.value);
                  }}
                />
              )}
            </div>
            {activity.daily.failed && (
              <Alert tone="error" className="text-xs">
                {t("preview.noticeError")}
              </Alert>
            )}
            <p className="pt-1 text-xs font-medium text-foreground">{t("preview.muted")}</p>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {bots.flatMap((b) =>
                b.folders
                  .filter((f) => f.valid)
                  .map((f) => (
                    <Checkbox
                      key={f.id}
                      checked={activity.daily.muted.includes(f.id)}
                      label={`${b.name} / ${f.name}`}
                      onChange={() => activity.daily.toggle(f.id)}
                    />
                  )),
              )}
            </div>
          </div>
        </details>
      </CardContent>
    </Card>
  );
}
