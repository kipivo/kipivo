import { useTranslations } from "@kipivo/i18n/desktop";
import type { Insight } from "@kipivo/protocol/domain";
import { Select, Button } from "@kipivo/ui/web";
import { botField as field } from "../bot/bot-settings";

import { panel, muted } from "./assistant-styles";
import type { BotAssistantPaneState } from "./use-bot-assistant";

export function AssistantNotes({
  panelData: { perform, api, scope, report },
  days,
  setDays,
  visibility,
  setVisibility,
  folder,
  setFolder,
  bot,
  topic,
  setTopic,
  text,
  setText,
  old,
  projectId,
  replace,
  conflict,
}: NonNullable<BotAssistantPaneState["notes"]>) {
  const t = useTranslations();
  return (
    <>
      <section className={panel}>
        <label>
          {t("assistant.days")}
          <input
            className={field}
            type="number"
            value={days}
            min={0}
            max={3650}
            onChange={(e) => setDays(Number(e.target.value))}
          />
        </label>
        <Select
          size="sm"
          className="w-full"
          aria-label={t("library.scope")}
          value={visibility}
          onChange={(nextValue) => setVisibility(nextValue as Insight["scope"])}
          options={(["bot", "project", "account"] as const).map((k) => ({
            value: k,
            label: t(`assistant.${k}`),
          }))}
        />
        {visibility === "project" && (
          <Select
            size="sm"
            className="w-full"
            aria-label={t("assistant.project")}
            value={folder}
            onChange={setFolder}
            options={[
              { value: "", label: t("assistant.project"), disabled: true },
              ...bot.folders.map((f) => ({ value: f.id, label: f.name })),
            ]}
          />
        )}
        <input
          className={field}
          placeholder={t("assistant.key")}
          maxLength={80}
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
        />
        <textarea
          className={field}
          placeholder={t("assistant.text")}
          maxLength={500}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        {old && (
          <p>
            {t("assistant.old")} · {old.text}
          </p>
        )}
        <Button
          disabled={!topic.trim() || !text.trim() || projectId === ""}
          onClick={() =>
            void perform(async () => {
              const result = await api.learn({
                ...scope,
                action: "save",
                scope: visibility,
                key: topic,
                text,
                projectId,
                days,
                confirm: true,
                ...replace(old),
              });
              setText("");
              setTopic("");
              return result;
            })
          }
        >
          {t(old ? "assistant.replace" : "assistant.save")}
        </Button>
      </section>
      {report.insights.map((i) => {
        const current = conflict(i.key, i.text, i.scope, i.projectId);
        const pending = i.state === "proposed" || i.state === "conflict";
        return (
          <article className={panel} key={i.id}>
            <strong>
              {i.key} · {t(`assistant.${i.state}`)}
            </strong>
            <p>{i.text}</p>
            <p className={muted}>
              {t(`assistant.${i.scope}`)} {bot.folders.find((f) => f.id === i.projectId)?.name} ·{" "}
              {i.source} · {i.sourceId} · {Math.round(i.confidence * 100)}%
            </p>
            {i.source !== "manual" && (
              <blockquote className="border-l-2 border-border pl-3">{i.evidence}</blockquote>
            )}
            <p className={muted}>
              {t("assistant.usage")} {i.uses} {i.lastUsed && new Date(i.lastUsed).toLocaleString()}{" "}
              {i.expiresAt &&
                t("assistant.expires") + " " + new Date(i.expiresAt).toLocaleDateString()}
            </p>
            {pending && current && (
              <p>
                {t("assistant.old")} · {current.text}
              </p>
            )}
            {pending && (
              <Button
                size="sm"
                onClick={() =>
                  void perform(() =>
                    api.learn({
                      ...scope,
                      id: i.id,
                      version: i.version,
                      action: current ? "replace" : "accept",
                      ...replace(current),
                      days,
                      confirm: true,
                    }),
                  )
                }
              >
                {t(current ? "assistant.replace" : "assistant.accept")}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                void perform(() =>
                  api.learn({
                    ...scope,
                    id: i.id,
                    version: i.version,
                    action: "forget",
                    confirm: true,
                  }),
                )
              }
            >
              {t("assistant.forget")}
            </Button>
          </article>
        );
      })}
    </>
  );
}
