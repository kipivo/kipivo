import { desktopErrorKey, useTranslations } from "@kipivo/i18n/desktop";
import { Dialog, SecretField, TextField } from "@kipivo/ui";
import { Check, ChevronLeft, KeyRound, Plus, Server, Trash2 } from "lucide-react";
import { useEffect, useState, type SubmitEvent } from "react";
import { providerSettings, type ProviderInfo, type SaveProvider } from "../../lib/agent.js";

type Fields = Pick<ProviderInfo, "name" | "baseUrl" | "model" | "contextWindow"> &
  Partial<Pick<ProviderInfo, "id" | "hasKey">>;
const defaults = { name: "", baseUrl: "", model: "", contextWindow: 32768 };
const presets = [
  {
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-flash",
    contextWindow: 1000000,
  },
  { ...defaults, name: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  { ...defaults, name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1" },
];
type Props = {
  selected?: string;
  close(): void;
  apply: (items: ProviderInfo[], useFirst: boolean) => Promise<void>;
};

export default function ProviderSettings({ selected, close, apply }: Props) {
  const t = useTranslations("app");
  const [items, setItems] = useState<ProviderInfo[]>();
  const [edit, setEdit] = useState<Fields>();
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<ReturnType<typeof desktopErrorKey>>();
  useEffect(() => {
    let active = true;
    void providerSettings({ type: "list" }).then(
      (items) => {
        if (active) setItems(items);
      },
      (reason) => {
        if (active) setError(desktopErrorKey(reason, "KIPIVO_CONFIG"));
      },
    );
    return () => {
      active = false;
    };
  }, []);

  function show(entry?: Fields) {
    setEdit(entry);
    setError(undefined);
    setRemoving(false);
  }

  async function update(action: SaveProvider | { type: "remove"; id: string }) {
    if (saving) return;
    setSaving(true);
    setError(undefined);
    try {
      const result = await providerSettings(action);
      setItems(result);
      await apply(result, action.type === "save");
      close();
    } catch (reason) {
      setError(desktopErrorKey(reason, "KIPIVO_CONFIG"));
    } finally {
      setSaving(false);
    }
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!edit || removing) return;
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? "").trim();
    void update({
      type: "save",
      id: edit.id ?? null,
      name: field("name"),
      model: field("model"),
      baseUrl: field("baseUrl"),
      contextWindow: Number(field("contextWindow")),
      apiKey: field("apiKey") || null,
    });
  }

  const providers = items ?? [];
  const action = "shrink-0 rounded-md bg-ink/6 px-2.5 py-1 text-xs font-medium hover:bg-ink/10";
  const row = "flex w-full items-center gap-3 px-3.5 py-3 text-left text-sm enabled:hover:bg-hover";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
      title={edit ? (edit.id ? t("providers.edit") : t("providers.connect")) : t("providers.title")}
      closeLabel={t("providers.close")}
      closeButton={!saving}
      width="min(33rem, 100vw - 1.5rem)"
      className="max-h-[90dvh] overflow-y-auto rounded-2xl border-line bg-surface text-ink"
    >
      {error && (
        <p role="alert" className="mb-3 text-sm text-accent">
          {t(error)}
        </p>
      )}
      {!items && !error && (
        <p role="status" className="text-secondary">
          {t("providers.loading")}
        </p>
      )}
      {items && !edit && (
        <>
          <h3 className="mb-2 text-[13px] font-semibold">{t("providers.credentials")}</h3>
          <div className="divide-y divide-line overflow-hidden rounded-xl bg-hover">
            {providers.map((profile) => (
              <button key={profile.id} className={row} onClick={() => show(profile)}>
                <KeyRound size={16} className="shrink-0 text-secondary" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{profile.name}</span>
                  <span className="block truncate text-xs text-secondary">
                    {profile.model} · {t(profile.hasKey ? "providers.keySaved" : "providers.noKey")}
                  </span>
                </span>
                {selected === profile.id && <Check size={15} aria-label={t("providers.active")} />}
                <span className={action}>{t("providers.editShort")}</span>
              </button>
            ))}
            {presets
              .filter((preset) => !providers.some((item) => item.name === preset.name))
              .map((preset) => (
                <button key={preset.name} className={row} onClick={() => show(preset)}>
                  {preset.name === "Ollama" ? (
                    <Server size={16} className="text-secondary" />
                  ) : (
                    <KeyRound size={16} className="text-secondary" />
                  )}
                  <span className="flex-1 font-medium">{preset.name}</span>
                  <span className={action}>{t("providers.connectShort")}</span>
                </button>
              ))}
            <button className={row + " text-accent"} onClick={() => show(defaults)}>
              <Plus size={16} />
              {t("providers.custom")}
            </button>
          </div>
          <p className="mt-3 text-xs/5 text-secondary">{t("providers.privacy")}</p>
        </>
      )}
      {edit && (
        <form onSubmit={submit} autoComplete="off">
          <fieldset disabled={saving} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField
                label={t("providers.name")}
                name="name"
                required
                maxLength={64}
                defaultValue={edit.name}
              />
              <TextField
                label={t("providers.model")}
                name="model"
                required
                maxLength={188}
                defaultValue={edit.model}
                spellCheck={false}
              />
            </div>
            <TextField
              label={t("providers.endpoint")}
              name="baseUrl"
              required
              type="url"
              maxLength={512}
              defaultValue={edit.baseUrl}
              placeholder="https://example.com/v1"
              spellCheck={false}
            />
            <SecretField
              label={t("providers.key")}
              name="apiKey"
              maxLength={4096}
              placeholder={t(edit.hasKey ? "providers.keepKey" : "providers.keyHint")}
            />
            <TextField
              label={t("providers.window")}
              name="contextWindow"
              required
              type="number"
              step={1}
              min={8192}
              max={2000000}
              defaultValue={edit.contextWindow}
            />
            <p className="text-xs/5 text-secondary">{t("providers.compatibility")}</p>
            {removing && edit.id ? (
              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
                <p className="mr-auto text-sm">{t("providers.confirm")}</p>
                <button type="button" className="tool" onClick={() => setRemoving(false)}>
                  {t("providers.cancel")}
                </button>
                <button
                  type="button"
                  className="tool bg-accent text-white enabled:hover:bg-accent/90 enabled:hover:text-white"
                  onClick={() => void update({ type: "remove", id: edit.id! })}
                >
                  {t("providers.remove")}
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-1 pt-2">
                <button type="button" className="tool -ml-2" onClick={() => show()}>
                  <ChevronLeft />
                  {t("providers.back")}
                </button>
                <div className="flex-1" />
                {edit.id && (
                  <button
                    type="button"
                    className="tool"
                    title={t("providers.remove")}
                    aria-label={t("providers.remove")}
                    onClick={() => setRemoving(true)}
                  >
                    <Trash2 />
                  </button>
                )}
                <button
                  type="submit"
                  className="rounded-lg bg-ink px-3 py-2 text-[13px] font-medium text-canvas hover:opacity-90 disabled:opacity-50"
                >
                  {t(saving ? "providers.saving" : "providers.use")}
                </button>
              </div>
            )}
          </fieldset>
        </form>
      )}
    </Dialog>
  );
}
