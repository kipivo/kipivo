import type {
  LocalePreference,
  SendKeyPreference,
  ThemePreference,
  UserPreferences,
} from "@kipivo/contract/api";
import {
  type AccountError,
  usePreferences as useWebLocalePreferences,
  useTranslations,
} from "@kipivo/i18n/web";
import {
  Kbd,
  LoadingForm,
  Select,
  SettingsGroup,
  SettingsItemRow,
  Spinner,
  StatusBanner,
  Switch,
  TextArea,
  ThemeThumb,
  Tooltip,
  cn,
  useTheme,
} from "@kipivo/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api.js";

interface PreferencesSectionProps {
  preferences: UserPreferences | null;
  loading: boolean;
  loadError: AccountError | null;
  onUpdated: (next: UserPreferences) => void;
}

type DraftPrefs = {
  locale: LocalePreference;
  theme: ThemePreference;
  sendKey: SendKeyPreference;
  expandTools: boolean;
  terminalFontSize: number;
  customInstructions: string;
};

function toDraftPrefs(preferences: UserPreferences | null): DraftPrefs {
  return {
    locale: preferences?.locale ?? "system",
    theme: preferences?.theme ?? "system",
    sendKey: preferences?.sendKey ?? "enter",
    expandTools: preferences?.expandTools ?? false,
    terminalFontSize: preferences?.terminalFontSize ?? 12,
    customInstructions: preferences?.customInstructions ?? "",
  };
}

function usePreferenceAutoSync({
  preferences,
  onUpdated,
  applyLocalUI,
}: {
  preferences: UserPreferences | null;
  onUpdated: (next: UserPreferences) => void;
  applyLocalUI: (next: Pick<DraftPrefs, "locale" | "theme">) => void;
}) {
  const [draft, setDraft] = useState<DraftPrefs>(() => toDraftPrefs(preferences));
  const latestRef = useRef<DraftPrefs>(draft);
  const dirtyRef = useRef(false);
  const runningRef = useRef(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [notice, setNotice] = useState<"saved" | "reset" | null>(null);
  const [error, setError] = useState<AccountError | null>(null);

  const clearPendingTimer = useCallback(() => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!preferences || dirtyRef.current || runningRef.current) return;
    const next = toDraftPrefs(preferences);
    latestRef.current = next;
    setDraft(next);
  }, [preferences]);

  useEffect(() => clearPendingTimer, [clearPendingTimer]);

  const flushSave = useCallback(async () => {
    if (runningRef.current || !dirtyRef.current) return;
    runningRef.current = true;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      while (dirtyRef.current) {
        dirtyRef.current = false;
        const updated = await api.preferences.update(latestRef.current);
        if (!dirtyRef.current) {
          onUpdated(updated);
          setNotice("saved");
        }
      }
    } catch {
      setError("preferencesSave");
    } finally {
      runningRef.current = false;
      setSaving(false);
    }
  }, [onUpdated]);

  const commitPatch = useCallback(
    (patch: Partial<DraftPrefs>, delayMs = 0) => {
      const next = { ...latestRef.current, ...patch };
      latestRef.current = next;
      setDraft(next);
      if (patch.locale !== undefined || patch.theme !== undefined) {
        applyLocalUI(next);
      }
      dirtyRef.current = true;
      setNotice(null);
      clearPendingTimer();
      if (delayMs > 0) {
        debounceRef.current = setTimeout(() => {
          debounceRef.current = null;
          void flushSave();
        }, delayMs);
      } else {
        void flushSave();
      }
    },
    [applyLocalUI, clearPendingTimer, flushSave],
  );

  const flushImmediately = useCallback(() => {
    clearPendingTimer();
    void flushSave();
  }, [clearPendingTimer, flushSave]);

  const reset = useCallback(async () => {
    clearPendingTimer();
    dirtyRef.current = false;
    setResetting(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await api.preferences.reset();
      const next = toDraftPrefs(updated);
      latestRef.current = next;
      setDraft(next);
      onUpdated(updated);
      applyLocalUI(next);
      setNotice("reset");
    } catch {
      setError("preferencesSave");
    } finally {
      setResetting(false);
    }
  }, [applyLocalUI, clearPendingTimer, onUpdated]);

  return { draft, saving, resetting, notice, error, commitPatch, flushImmediately, reset };
}

export function PreferencesSection({
  preferences,
  loading,
  loadError,
  onUpdated,
}: PreferencesSectionProps) {
  const t = useTranslations("common");
  const webPreferences = useWebLocalePreferences();
  const { setTheme } = useTheme();

  const applyLocalUI = useCallback(
    (next: Pick<DraftPrefs, "locale" | "theme">) => {
      if (next.locale === "en" || next.locale === "zh-CN") {
        webPreferences.language.onChange(next.locale);
      }
      setTheme(next.theme);
    },
    [setTheme, webPreferences.language],
  );

  const { draft, saving, resetting, notice, error, commitPatch, flushImmediately, reset } =
    usePreferenceAutoSync({ preferences, onUpdated, applyLocalUI });

  if (loading && !preferences) {
    return <LoadingForm label={t("console.loading")} fields={4} withTextarea />;
  }

  const themeChoices: readonly { value: ThemePreference; label: string }[] = [
    { value: "system", label: t("account.themeSystem") },
    { value: "light", label: t("account.themeLight") },
    { value: "dark", label: t("account.themeDark") },
  ];

  return (
    <div>
      {loadError && (
        <StatusBanner tone="error" className="mb-3">
          {t(`error.${loadError}`)}
        </StatusBanner>
      )}

      <SettingsGroup
        title={t("console.sectionAppearance")}
        action={
          <span
            role="status"
            className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-0.5 text-[11.5px] text-secondary"
          >
            {saving ? (
              <>
                <Spinner size={11} />
                <span>{t("account.savingPreferences")}</span>
              </>
            ) : notice === "saved" ? (
              <>
                <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                <span>{t("account.preferencesSaved")}</span>
              </>
            ) : notice === "reset" ? (
              <>
                <span className="size-1.5 rounded-full bg-info" aria-hidden="true" />
                <span>{t("account.preferencesReset")}</span>
              </>
            ) : (
              <>
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="4" y="11" width="16" height="10" rx="2" />
                  <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                </svg>
                <span>{t("account.autoSyncBadge")}</span>
              </>
            )}
          </span>
        }
      >
        <SettingsItemRow label={t("account.themeLabel")}>
          <div
            role="radiogroup"
            aria-label={t("account.themeLabel")}
            className="inline-flex flex-wrap gap-1.5"
          >
            {themeChoices.map((option) => {
              const selected = draft.theme === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={resetting}
                  onClick={() => commitPatch({ theme: option.value })}
                  className={cn(
                    "flex cursor-pointer flex-col items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11.5px] font-medium outline-none transition-colors disabled:opacity-50",
                    selected
                      ? "border-ink/45 bg-surface text-ink shadow-[0_1px_2px_rgba(0,0,0,0.06)]"
                      : "border-line bg-surface/55 text-secondary hover:border-ink/25 hover:text-ink",
                  )}
                >
                  <ThemeThumb kind={option.value} />
                  <span>{option.label}</span>
                </button>
              );
            })}
          </div>
        </SettingsItemRow>

        <SettingsItemRow label={t("account.languageLabel")}>
          <Select
            name="locale"
            size="sm"
            aria-label={t("account.languageLabel")}
            value={draft.locale}
            disabled={resetting}
            className="w-full sm:w-44"
            options={[
              { value: "system", label: t("account.languageSystem") },
              { value: "en", label: "English" },
              { value: "zh-CN", label: "简体中文" },
            ]}
            onChange={(value) =>
              commitPatch({ locale: value === "en" || value === "zh-CN" ? value : "system" })
            }
          />
        </SettingsItemRow>
      </SettingsGroup>

      <SettingsGroup title={t("console.sectionWorkspace")}>
        <SettingsItemRow label={t("account.sendKeyLabel")}>
          <div
            role="radiogroup"
            aria-label={t("account.sendKeyLabel")}
            className="inline-flex flex-wrap gap-1.5"
          >
            {(
              [
                { value: "enter" as const, label: t("account.sendKeyEnter"), mod: false },
                { value: "modEnter" as const, label: t("account.sendKeyModEnter"), mod: true },
              ] as const
            ).map((item) => {
              const selected = draft.sendKey === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  role="radio"
                  aria-label={item.label}
                  aria-checked={selected}
                  disabled={resetting}
                  onClick={() => commitPatch({ sendKey: item.value })}
                  className={cn(
                    "inline-flex h-8.5 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium outline-none transition-colors disabled:opacity-50",
                    selected
                      ? "border-ink/45 bg-surface text-ink shadow-[0_1px_2px_rgba(0,0,0,0.06)]"
                      : "border-line bg-surface/55 text-secondary hover:border-ink/25 hover:text-ink",
                  )}
                >
                  {item.mod && <Kbd>⌘/Ctrl</Kbd>}
                  <Kbd>↵</Kbd>
                </button>
              );
            })}
          </div>
        </SettingsItemRow>

        <SettingsItemRow label={t("account.expandToolsLabel")}>
          <Switch
            name="expandTools"
            aria-label={t("account.expandToolsLabel")}
            checked={draft.expandTools}
            disabled={resetting}
            onChange={(event) => commitPatch({ expandTools: event.currentTarget.checked })}
          />
        </SettingsItemRow>

        <SettingsItemRow label={t("account.terminalFontSizeLabel")}>
          <code
            style={{ fontSize: `${draft.terminalFontSize}px` }}
            className="rounded-md border border-line bg-surface px-2 py-0.5 font-mono leading-none text-ink tabular-nums"
          >
            $ kipivo · {draft.terminalFontSize}px
          </code>
          <input
            name="terminalFontSize"
            aria-label={t("account.terminalFontSizeLabel")}
            type="range"
            min={10}
            max={24}
            step={1}
            value={draft.terminalFontSize}
            disabled={resetting}
            onChange={(event) => commitPatch({ terminalFontSize: Number(event.target.value) }, 280)}
            className="h-8 w-28 accent-ink sm:w-32"
          />
        </SettingsItemRow>
      </SettingsGroup>

      <SettingsGroup
        title={
          <span className="inline-flex items-center gap-1.5">
            <span>{t("console.sectionPersonalization")}</span>
            <Tooltip content={t("account.customInstructionsHint")}>
              <button
                type="button"
                aria-label={t("account.customInstructionsHint")}
                className="inline-flex size-4 cursor-help items-center justify-center rounded-full text-secondary hover:text-ink"
              >
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="9.5" />
                  <path d="M12 16v-4.5M12 8h.01" />
                </svg>
              </button>
            </Tooltip>
          </span>
        }
        action={
          <button
            type="button"
            disabled={resetting || saving}
            onClick={() => void reset()}
            className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-secondary underline-offset-4 hover:text-ink hover:underline disabled:opacity-50"
          >
            {resetting && <Spinner size={11} />}
            <span>{t("account.resetPreferences")}</span>
          </button>
        }
      >
        <div className="p-3.5">
          <TextArea
            name="customInstructions"
            aria-label={t("account.customInstructionsLabel")}
            minRows={3}
            maxRows={8}
            maxLength={4000}
            counter
            value={draft.customInstructions}
            disabled={resetting}
            placeholder={t("account.customInstructionsPlaceholder")}
            onChange={(event) =>
              commitPatch({ customInstructions: event.currentTarget.value }, 600)
            }
            onBlur={flushImmediately}
          />
        </div>
      </SettingsGroup>

      {error && (
        <StatusBanner tone="error" className="mt-3">
          {t(`error.${error}`)}
        </StatusBanner>
      )}
    </div>
  );
}
