import { useTranslations } from "@kipivo/i18n/desktop";
import { Select, Button } from "@kipivo/ui/web";
import { botField as field } from "../bot/bot-settings";

import { panel, muted, row } from "./assistant-styles";
import type { BotAssistantPaneState } from "./use-bot-assistant";

export function AssistantSettings({
  panelData: { perform, api, scope, report },
  p,
  setPolicy,
  setPermission,
  permission,
  policy,
  locale,
}: NonNullable<BotAssistantPaneState["settings"]>) {
  const t = useTranslations();
  return (
    <section className={panel}>
      {(["enabled", "follow", "learn", "notify"] as const).map((k) => (
        <label key={k} className={row}>
          <input
            type="checkbox"
            checked={p[k]}
            onChange={(e) => {
              setPolicy({ ...p, [k]: e.target.checked });
              if (k === "notify" && e.target.checked && typeof Notification !== "undefined")
                void Notification.requestPermission()
                  .then((status) => setPermission(status === "granted"))
                  .catch(() => setPermission(false));
            }}
          />
          {t(`assistant.${k}`)}
        </label>
      ))}
      <div className="block">
        {p.notify && !permission && (
          <span className="block text-muted-foreground">{t("plans.unavailable")}</span>
        )}
        <Select
          label={
            <>
              {t("assistant.model")} · {t("assistant.calls")} {report.calls}
            </>
          }
          size="sm"
          className="w-full"
          value={p.revision ?? ""}
          onChange={(nextValue) => {
            const m = report.profiles.find((m) => m.revision === nextValue);
            setPolicy({ ...p, profile: m?.name ?? null, revision: m?.revision ?? null });
          }}
          options={[
            { value: "", label: t("assistant.rules") },
            ...(p.profile && !report.profiles.some((m) => m.revision === p.revision)
              ? [
                  {
                    value: p.revision ?? "",
                    label: [p.profile, "·", t("assistant.unavailable")].join(" "),
                    disabled: true,
                  },
                ]
              : []),
            ...report.profiles.map((m) => ({
              value: m.revision,
              label: [m.name, "·", m.endpoint, m.local ? t("assistant.local") : ""].join(" "),
              disabled: !m.ready,
            })),
          ]}
        />
      </div>
      <Select
        label={t("assistant.reviewer")}
        size="sm"
        className="w-full"
        value={p.reviewer?.revision ?? ""}
        onChange={(nextValue) => {
          const m = report.profiles.find((m) => m.revision === nextValue);
          setPolicy({
            ...p,
            reviewer: m ? { name: m.name, revision: m.revision } : null,
          });
        }}
        options={[
          { value: "", label: t("assistant.rules") },
          ...(p.reviewer && !report.profiles.some((m) => m.revision === p.reviewer?.revision)
            ? [
                {
                  value: p.reviewer.revision,
                  label: [p.reviewer.name, "·", t("assistant.unavailable")].join(" "),
                  disabled: true,
                },
              ]
            : []),
          ...report.profiles.map((m) => ({
            value: m.revision,
            label: `${m.name} · ${m.endpoint}`,
            disabled: !m.ready,
          })),
        ]}
      />
      <p className={muted}>{t("assistant.privacy")}</p>
      <div className="grid grid-cols-2 gap-2">
        {(["limit", "hourly", "quietFrom", "quietUntil"] as const).map((k) => (
          <label key={k}>
            {t(`assistant.${k}`)}
            <input
              type="number"
              className={field}
              min={0}
              max={k === "limit" ? 100 : k === "hourly" ? 20 : 23}
              value={p[k]}
              onChange={(e) => setPolicy({ ...p, [k]: Number(e.target.value) })}
            />
          </label>
        ))}
      </div>
      <p>{t("assistant.sources")}</p>
      {report.sources.map((s) => (
        <label key={s} className={row}>
          <input
            type="checkbox"
            checked={p.sources.includes(s)}
            onChange={(e) =>
              setPolicy({
                ...p,
                sources: e.target.checked ? [...p.sources, s] : p.sources.filter((v) => v !== s),
              })
            }
          />
          {s}
        </label>
      ))}
      <Button
        disabled={!policy}
        onClick={() =>
          void perform(async () => {
            const result = await api.configure({
              ...scope,
              policy: {
                ...p,
                language: locale.startsWith("zh") ? "zh" : "en",
                sources: p.sources.filter((s) => report.sources.includes(s)),
              },
              confirm: true,
            });
            setPolicy(undefined);
            return result;
          })
        }
      >
        {t("assistant.confirm")}
      </Button>
      <Button variant="ghost" onClick={() => setPolicy(undefined)}>
        {t("common.cancel")}
      </Button>
    </section>
  );
}
