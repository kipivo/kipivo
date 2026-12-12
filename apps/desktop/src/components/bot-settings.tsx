import type { CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { Bot, BotConfig } from "@kipivo/protocol/domain";
import { Button } from "@kipivo/ui/web";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

export const botField =
  "block w-full rounded-md border border-border bg-background px-3 py-2 text-sm placeholder:text-muted-foreground";
const panel = "mx-auto flex w-full max-w-xl flex-col gap-4 overflow-auto p-6 text-sm";
type Profiles = Awaited<ReturnType<CoreRpcClient["providers"]["list"]>>;
type Skill = Awaited<ReturnType<CoreRpcClient["skills"]["list"]>>[number];

export function BotEditor({
  rpc,
  bot,
  busy,
  profiles,
  onSave,
  onCancel,
  onSettings,
}: {
  rpc: CoreRpcClient;
  bot?: Bot;
  busy: boolean;
  profiles: Profiles;
  onSave: (config: BotConfig) => void;
  onCancel?: () => void;
  onSettings: () => void;
}) {
  const t = useTranslations();
  const enabled = profiles.filter((profile) => profile.hasApiKey);
  const [skills, setSkills] = useState<Skill[]>();
  const [skillsError, setSkillsError] = useState(false);
  const [environment, setEnvironment] = useState<Bot["environment"]>(bot?.environment ?? "local");
  useEffect(() => {
    let stale = false;
    void rpc.skills.list().then(
      (items) => {
        if (!stale) setSkills([...new Map(items.map((skill) => [skill.name, skill])).values()]);
      },
      () => {
        if (!stale) setSkillsError(true);
      },
    );
    return () => {
      stale = true;
    };
  }, [rpc]);
  const missing = bot?.skills.filter((name) => !skills?.some((skill) => skill.name === name)) ?? [];
  return (
    <form
      className={panel}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const value = (key: string) => String(data.get(key) ?? "").trim();
        onSave({
          name: value("name"),
          avatar: value("avatar"),
          instructions: value("instructions"),
          modelProfile: value("model") || undefined,
          environment,
          skills: data.getAll("skills").map(String),
        });
      }}
    >
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">{t(bot ? "bot.edit" : "bot.add")}</h2>
        {!bot && <p className="text-muted-foreground">{t("bot.intro")}</p>}
      </div>
      <div className="flex gap-3">
        <label className="w-24 space-y-1">
          <span>{t("bot.avatar")}</span>
          <input
            name="avatar"
            placeholder={bot?.name.slice(0, 1) ?? "K"}
            maxLength={16}
            className={botField}
            defaultValue={bot?.avatar}
          />
        </label>
        <label className="flex-1 space-y-1">
          <span>{t("bot.name")}</span>
          <input
            name="name"
            required
            pattern=".*\S.*"
            maxLength={72}
            className={botField}
            defaultValue={bot?.name}
          />
        </label>
      </div>
      <label className="space-y-1">
        <span>{t("bot.model")}</span>
        <select
          name="model"
          required
          disabled={!enabled.length}
          key={enabled.map((p) => p.name).join("\n")}
          className={botField}
          defaultValue={bot?.modelProfile ?? enabled[0]?.name}
        >
          {(!enabled.length ||
            (bot && !enabled.some((profile) => profile.name === bot.modelProfile))) && (
            <option disabled value={bot?.modelProfile ?? ""}>
              {bot?.modelProfile ?? t("bot.chooseModel")}
            </option>
          )}
          {enabled.map((p) => (
            <option key={p.name} value={p.name}>
              {p.name} · {p.modelId} · {p.baseUrl ?? p.provider}
            </option>
          ))}
        </select>
      </label>
      {!enabled.length && (
        <Button type="button" variant="secondary" onClick={onSettings}>
          {t("cockpit.addKey")}
        </Button>
      )}
      <label className="space-y-1">
        <span>{t("bot.instructions")}</span>
        <textarea
          rows={3}
          name="instructions"
          maxLength={4000}
          className={botField}
          defaultValue={bot?.instructions}
        />
      </label>
      <label className="space-y-1">
        <span>{t("bot.environment")}</span>
        <select
          className={botField}
          value={environment}
          onChange={(event) => setEnvironment(event.target.value as Bot["environment"])}
        >
          {(["local", "container", "remote"] as const).map((kind) => (
            <option value={kind} key={kind}>
              {t(`bot.${kind}`)}
            </option>
          ))}
        </select>
        {environment === "remote" && (
          <p className="text-sm text-destructive">{t("bot.remoteWarning")}</p>
        )}
      </label>
      <fieldset className="space-y-2">
        <legend className="mb-1">{t("bot.skills")}</legend>
        {!skills?.length && (
          <p className="text-xs text-muted-foreground">
            {t(skillsError ? "bot.skillsError" : skills ? "bot.noSkills" : "bot.syncing")}
          </p>
        )}
        {skills?.map((skill) => (
          <label key={skill.name} className="flex items-start gap-2 break-words">
            <input
              type="checkbox"
              className="mt-1"
              name="skills"
              value={skill.name}
              defaultChecked={bot?.skills.includes(skill.name)}
            />
            <span>
              {skill.name}
              <span className="block text-xs text-muted-foreground">{skill.description}</span>
            </span>
          </label>
        ))}
        {missing.map((name) => (
          <label key={name} className="flex items-center gap-2">
            <input type="checkbox" name="skills" value={name} defaultChecked />
            {name}
          </label>
        ))}
      </fieldset>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          {t(bot ? "bot.update" : "bot.create")}
        </Button>
        {onCancel && (
          <Button type="button" disabled={busy} variant="ghost" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
        )}
      </div>
    </form>
  );
}

export function BotFolders({
  rpc,
  bot,
  busy,
  perform,
  onChange,
}: {
  rpc: CoreRpcClient;
  bot: Bot;
  busy: boolean;
  perform: (action: () => Promise<void>) => Promise<void>;
  onChange: (bot: Bot) => void;
}) {
  const t = useTranslations();
  const scope = { workspaceId: bot.workspaceId, botId: bot.id };
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [removing, setRemoving] = useState<string>();
  const [writable, setWritable] = useState(false);
  return (
    <div className={panel}>
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">{t("bot.folders")}</h2>
        <p className="text-muted-foreground">{t("bot.folderHelp")}</p>
      </div>
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void perform(async () => {
            onChange(
              await rpc.bots.bindFolder({
                ...scope,
                rootPath: path,
                name: name.trim() || undefined,
                access: writable ? "write" : "read",
              }),
            );
            setPath("");
            setName("");
            setWritable(false);
          });
        }}
      >
        <div className="flex items-center gap-2">
          <input
            aria-label={t("bot.rootPath")}
            className={botField}
            value={path}
            required
            maxLength={4096}
            onChange={(e) => setPath(e.target.value)}
            placeholder={t("bot.rootPath")}
          />
          <Button
            type="button"
            disabled={busy}
            variant="secondary"
            onClick={() =>
              void perform(async () => {
                const picked = await invoke<string | null>("kipivo_pick_folder");
                if (picked) setPath(picked);
              })
            }
          >
            {t("bot.pick")}
          </Button>
        </div>
        <input
          aria-label={t("bot.folderName")}
          className={botField}
          value={name}
          maxLength={72}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("bot.folderName")}
        />
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={writable}
              onChange={(e) => setWritable(e.target.checked)}
            />
            {t("bot.grant")}
          </label>
          <Button type="submit" disabled={busy || !path.trim() || bot.folders.length >= 32}>
            {t("bot.bind")}
          </Button>
        </div>
      </form>
      <ul className="divide-y divide-border border-t border-border">
        {bot.folders.map((folder) => (
          <li key={folder.id} className="flex flex-wrap items-center gap-2 py-3">
            <div className="min-w-32 flex-1 break-all">
              <strong>{folder.name}</strong> · {folder.kind}
              <p className="mt-1 text-xs text-muted-foreground">{folder.rootPath}</p>
            </div>
            {removing === folder.id ? (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      onChange(await rpc.bots.unbind({ ...scope, projectId: folder.id }));
                      setRemoving(undefined);
                    })
                  }
                >
                  {t("bot.removeConfirm")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setRemoving(undefined)}
                >
                  {t("common.cancel")}
                </Button>
              </>
            ) : (
              <>
                <select
                  className="rounded-md border border-border bg-background p-2 text-xs"
                  aria-label={t("bot.permission", { name: folder.name })}
                  disabled={busy}
                  value={folder.access}
                  onChange={(event) => {
                    const access = event.target.value === "write" ? "write" : "read";
                    void perform(async () =>
                      onChange(await rpc.bots.access({ ...scope, projectId: folder.id, access })),
                    );
                  }}
                >
                  <option value="read">{t("bot.read")}</option>
                  <option value="write">{t("bot.write")}</option>
                </select>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setRemoving(folder.id)}
                >
                  {t("bot.remove")}
                </Button>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

type BrowserAction = "open" | "focus" | "pause" | "clear";

export function BotBrowser({ userId, botId }: { userId: string; botId: string }) {
  const t = useTranslations();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [status, setStatus] = useState<"browserError" | "browserDone" | "browserPaused">();
  async function run(action: BrowserAction, url?: string) {
    setBusy(true);
    setStatus(undefined);
    try {
      await invoke("kipivo_bot_browser", { userId, botId, action, url });
      setConfirm(false);
      if (action === "clear") setStatus("browserDone");
      if (action === "pause") setStatus("browserPaused");
    } catch {
      setStatus("browserError");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={panel}>
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">{t("bot.browser")}</h2>
        <p className="text-muted-foreground">{t("bot.browserHelp")}</p>
      </div>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void run("open", String(new FormData(event.currentTarget).get("url") ?? ""));
        }}
      >
        <input
          type="url"
          name="url"
          required
          pattern="https://.+"
          placeholder="https://"
          aria-label={t("bot.address")}
          className={botField}
          autoComplete="off"
        />
        <Button type="submit" disabled={busy}>
          {t("bot.browserOpen")}
        </Button>
      </form>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy} onClick={() => void run("focus")}>
          {t("bot.browserFocus")}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => void run("pause")}>
          {t("bot.browserPause")}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => setConfirm(true)}>
          {t("bot.browserClear")}
        </Button>
      </div>
      {confirm && (
        <div className="space-y-2">
          <p>{t("bot.browserConfirm")}</p>
          <Button variant="secondary" disabled={busy} onClick={() => void run("clear")}>
            {t("bot.browserClear")}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => setConfirm(false)}>
            {t("common.cancel")}
          </Button>
        </div>
      )}
      {status && (
        <p role="status" className={status === "browserError" ? "text-destructive" : ""}>
          {t(`bot.${status}`)}
        </p>
      )}
    </div>
  );
}
