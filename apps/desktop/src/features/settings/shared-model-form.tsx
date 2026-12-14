import type { CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
import { useEffect, useState } from "react";

type Profile = Awaited<ReturnType<CoreRpcClient["providers"]["list"]>>[number];
export const modelInputProps = {
  autoCorrect: "off",
  autoCapitalize: "none",
  spellCheck: false,
  autoComplete: "off",
} as const;

const field = "min-w-0 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs";

export function SharedModelForm({
  source,
  providers,
  rpc,
  onClose,
  onAdded,
  onDirtyChange,
}: {
  source: Profile;
  providers: Profile[];
  rpc: CoreRpcClient;
  onClose: () => void;
  onAdded: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const t = useTranslations();
  const [modelId, setModelId] = useState("");
  const [name, setName] = useState("");
  const [options, setOptions] = useState<string[]>();
  const [busy, setBusy] = useState<"list" | "save">();
  const [error, setError] = useState<string>();
  const formDirty = Boolean(modelId.trim() || name.trim());
  useEffect(() => {
    onDirtyChange?.(formDirty);
    return () => onDirtyChange?.(false);
  }, [formDirty, onDirtyChange]);
  const ref = { profileName: source.name, modelRevision: source.modelRevision };
  const selected = modelId.trim();
  const used = new Set(
    providers
      .filter(
        (p) =>
          p.provider === source.provider &&
          p.baseUrl === source.baseUrl &&
          p.secretKeyName === source.secretKeyName,
      )
      .map((p) => p.modelId),
  );
  const matches = options?.filter(
    (id) => !used.has(id) && id.toLowerCase().includes(selected.toLowerCase()),
  );
  const defaultName = selected.slice(0, 120);
  const duplicate =
    used.has(selected) || providers.some((p) => p.name === (name.trim() || defaultName));

  async function list() {
    setBusy("list");
    setError(undefined);
    try {
      setOptions(await rpc.providers.availableModels(ref));
    } catch {
      setOptions([]);
    } finally {
      setBusy(undefined);
    }
  }

  async function save() {
    if (busy || !selected || duplicate) return;
    setError(undefined);
    setBusy("save");
    try {
      const result = await rpc.providers.addModel({
        ...ref,
        modelId: selected,
        name: name.trim() || defaultName,
      });
      if (result === "added") await onAdded();
      else setError(t(result === "duplicate" ? "settings.duplicateModel" : "studio.reselect"));
    } catch {
      setError(t("settings.profileError"));
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <form
      className="mt-2 space-y-2 border-t border-border pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <p className="break-words text-muted-foreground">
        {t("settings.reuse", {
          name: source.name,
          host: source.baseUrl ? new URL(source.baseUrl).origin : source.provider,
        })}
      </p>
      <div className="flex items-center gap-2">
        <input
          {...modelInputProps}
          type="text"
          autoFocus
          required
          className={field + " font-mono"}
          value={modelId}
          maxLength={200}
          disabled={busy === "save"}
          placeholder={t("settings.enterModel")}
          aria-label={t("settings.enterModel")}
          onChange={(e) => {
            setModelId(e.target.value);
            setError(undefined);
          }}
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!!busy}
          onClick={() => void list()}
        >
          {t(busy === "list" ? "settings.loadingModels" : "settings.getModels")}
        </Button>
      </div>
      {matches &&
        !(matches.length === 1 && matches[0] === selected) &&
        (matches.length ? (
          <div className="max-h-36 overflow-auto rounded-md border border-border bg-background">
            {matches.map((id) => (
              <button
                key={id}
                type="button"
                className="block w-full break-all px-2 py-1 text-left font-mono hover:bg-muted focus:bg-muted"
                disabled={!!busy}
                onClick={() => {
                  setModelId(id);
                  setError(undefined);
                }}
              >
                {id}
              </button>
            ))}
          </div>
        ) : (
          <p role="status" className="text-muted-foreground">
            {t(options?.length ? "settings.noMatches" : "settings.listUnavailable")}
          </p>
        ))}
      <label className="flex items-center gap-2">
        <span className="shrink-0">{t("settings.profileLabel")}</span>
        <input
          {...modelInputProps}
          className={field}
          value={name}
          maxLength={120}
          disabled={busy === "save"}
          placeholder={defaultName || t("settings.nameHint")}
          onChange={(e) => {
            setName(e.target.value);
            setError(undefined);
          }}
        />
      </label>
      {(error || duplicate) && (
        <p role="alert" className="text-destructive">
          {error ?? t("settings.duplicateModel")}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy === "save"}
          onClick={onClose}
        >
          {t("settings.close")}
        </Button>
        <Button size="sm" type="submit" disabled={!selected || duplicate || !!busy}>
          {t("settings.add")}
        </Button>
      </div>
    </form>
  );
}
