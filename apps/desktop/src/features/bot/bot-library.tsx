import type { CoreRpcClient } from "@kipivo/client";
import { useLocale, useTranslations } from "@kipivo/i18n/desktop";
import type { Bot, BotTemplate } from "@kipivo/protocol/domain";
import { Button } from "@kipivo/ui/web";
import { useEffect, useState } from "react";

import { type BotPanelProps as Base, field, scopeOf } from "./bot-panel";

export function BotTemplatePicker({ rpc }: { rpc: CoreRpcClient }) {
  const t = useTranslations();
  const { locale } = useLocale();
  const [templates, setTemplates] = useState<BotTemplate[]>([]);
  useEffect(() => {
    let stale = false;
    void rpc.botLibrary.templates({ language: locale === "en" ? "en" : "zh" }).then(
      (list) => {
        if (!stale) setTemplates(list);
      },
      () => {
        if (!stale) setTemplates([]);
      },
    );
    return () => {
      stale = true;
    };
  }, [rpc, locale]);
  if (!templates.length) return null;
  return (
    <label className="space-y-1">
      <span>{t("library.template")}</span>
      <select
        className={field}
        onChange={(e) => {
          const template = templates.find((item) => item.id === e.currentTarget.value);
          const form = e.currentTarget.form;
          for (const key of ["name", "avatar", "instructions"] as const) {
            const input = form?.elements.namedItem(key);
            if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)
              input.value = template?.[key] ?? "";
          }
        }}
      >
        <option value="">{t("library.blank")}</option>
        {templates.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function BotActions({
  bot,
  busy,
  rpc,
  perform,
  onChanged,
}: { onChanged: (next?: Bot) => Promise<void> } & Base) {
  const t = useTranslations();
  const [action, setAction] = useState<"copy" | "disable" | "remove">();
  const scope = scopeOf(bot);
  const confirm = (name: string) =>
    void perform(async () => {
      if (action === "copy") await onChanged(await rpc.botLibrary.copy({ ...scope, name }));
      if (action === "disable")
        await onChanged(await rpc.botLibrary.disable({ ...scope, confirm: true }));
      if (action === "remove") {
        await rpc.botLibrary.remove({ ...scope, confirm: true });
        await onChanged();
      }
      setAction(undefined);
    });
  return (
    <div className="mx-auto w-full max-w-xl px-6 pt-3 text-sm">
      {bot.disabled && <p className="mb-2">{t("library.blocked")}</p>}
      {action ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            confirm(String(new FormData(e.currentTarget).get("copy") ?? ""));
          }}
        >
          {action === "copy" ? (
            <>
              <p>{t("library.copyText")}</p>
              <input
                aria-label={t("library.copyName")}
                className={field}
                placeholder={t("library.copyName")}
                name="copy"
                required
                maxLength={72}
              />
            </>
          ) : (
            <p className="break-words">
              {t(action === "remove" ? "library.removeText" : "library.disableText", {
                name: bot.name,
              })}
            </p>
          )}
          <div className="flex gap-1">
            <Button type="submit" size="sm" disabled={busy}>
              {t("library.confirm")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy}
              variant="ghost"
              onClick={() => setAction(undefined)}
            >
              {t("common.cancel")}
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-1">
          <Button size="sm" disabled={busy} variant="secondary" onClick={() => setAction("copy")}>
            {t("library.copy")}
          </Button>
          {bot.disabled ? (
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                void perform(async () => onChanged(await rpc.botLibrary.enable(scope)))
              }
            >
              {t("library.enable")}
            </Button>
          ) : (
            <Button size="sm" disabled={busy} variant="ghost" onClick={() => setAction("disable")}>
              {t("library.disable")}
            </Button>
          )}
          <Button
            size="sm"
            disabled={busy}
            variant="ghost"
            className="text-destructive"
            onClick={() => setAction("remove")}
          >
            {t("library.remove")}
          </Button>
        </div>
      )}
    </div>
  );
}
