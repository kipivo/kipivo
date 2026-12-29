import { Cloud, HardDrive, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { Workspace } from "../../app/controller.js";
import type { UserSettings } from "../../bindings.gen.js";
import { isLocale, languageNames } from "../../i18n/index.js";
import { InfoTip, SettingsGroup, SettingsRow, ThemeThumb } from "./settings-group.js";

type PreferenceDraft = Pick<
  UserSettings,
  "sendKey" | "expandTools" | "terminalShell" | "terminalFontSize" | "customInstructions"
>;

function toPreferenceDraft(settings: UserSettings): PreferenceDraft {
  return {
    sendKey: settings.sendKey,
    expandTools: settings.expandTools,
    terminalShell: settings.terminalShell,
    terminalFontSize: settings.terminalFontSize,
    customInstructions: settings.customInstructions,
  };
}

function useDesktopPreferenceAutoSave(app: Workspace) {
  const settings = app.state.settings;
  const [draft, setDraft] = useState<PreferenceDraft>(() => toPreferenceDraft(settings));
  const [saving, setSaving] = useState(false);

  const latestRef = useRef<UserSettings>(settings);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirtyInstructionsRef = useRef(false);

  useEffect(() => {
    latestRef.current = settings;
    setDraft((prev) => ({
      ...toPreferenceDraft(settings),
      customInstructions: dirtyInstructionsRef.current
        ? prev.customInstructions
        : settings.customInstructions,
    }));
  }, [settings]);

  useEffect(
    () => () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    },
    [],
  );

  const persist = useCallback(
    async (patch: Partial<PreferenceDraft>) => {
      const next: UserSettings = {
        ...latestRef.current,
        ...patch,
        locale: app.localePref,
        theme: app.theme,
      };
      latestRef.current = next;
      setSaving(true);
      try {
        await app.saveSettings(next);
      } finally {
        setSaving(false);
      }
    },
    [app],
  );

  const updateImmediate = useCallback(
    (patch: Partial<PreferenceDraft>) => {
      setDraft((prev) => ({ ...prev, ...patch }));
      void persist(patch);
    },
    [persist],
  );

  const updateDebounced = useCallback(
    (patch: Partial<PreferenceDraft>, delayMs: number, markInstructionsDirty = false) => {
      if (markInstructionsDirty) dirtyInstructionsRef.current = true;
      setDraft((prev) => ({ ...prev, ...patch }));
      latestRef.current = {
        ...latestRef.current,
        ...patch,
        locale: app.localePref,
        theme: app.theme,
      };
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        debounceRef.current = null;
        dirtyInstructionsRef.current = false;
        void persist({});
      }, delayMs);
    },
    [app.localePref, app.theme, persist],
  );

  const flushInstructions = useCallback(() => {
    if (!dirtyInstructionsRef.current) return;
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    dirtyInstructionsRef.current = false;
    void persist({ customInstructions: latestRef.current.customInstructions });
  }, [persist]);

  return { draft, saving, updateImmediate, updateDebounced, flushInstructions };
}

export function Appearance({ app }: { app: Workspace }) {
  const { t, state, busy } = app;
  const idPrefix = useId();
  const { draft, saving, updateImmediate, updateDebounced, flushInstructions } =
    useDesktopPreferenceAutoSave(app);

  const syncKey = (
    state.settingsSync in t.syncStatus ? state.settingsSync : "local"
  ) as keyof typeof t.syncStatus;
  const charCount = Array.from(draft.customInstructions).length;

  return (
    <div className="settings-sections">
      <SettingsGroup
        title={t.sectionAppearance}
        action={
          <span className="sync-pill" role="status">
            {saving ? (
              <>
                <RefreshCw className="spin" />
                <span>{t.savingPreferences}</span>
              </>
            ) : syncKey === "synced" ? (
              <>
                <Cloud />
                <span>{t.syncStatus.synced}</span>
              </>
            ) : (
              <>
                <HardDrive />
                <span>{t.syncStatus[syncKey]}</span>
              </>
            )}
            {state.account.status === "signedIn" && !saving && (
              <button
                type="button"
                className="icon small"
                aria-label={t.syncNow}
                title={t.syncNow}
                disabled={busy}
                onClick={() => void app.syncSettings()}
              >
                <RefreshCw />
              </button>
            )}
          </span>
        }
      >
        <SettingsRow
          setting="language"
          label={t.language}
          htmlFor={`${idPrefix}-lang`}
          className="line"
        >
          <select
            id={`${idPrefix}-lang`}
            aria-label={t.language}
            value={app.localePref}
            disabled={busy}
            onChange={(e) => {
              const val = e.target.value;
              app.setLanguage(isLocale(val) ? val : "system");
            }}
          >
            <option value="system">{t.followSystem}</option>
            {Object.entries(languageNames).map(([locale, name]) => (
              <option key={locale} value={locale}>
                {name}
              </option>
            ))}
          </select>
        </SettingsRow>

        <SettingsRow setting="theme" label={t.theme} className="line">
          <div className="segmented theme-cards">
            {(["system", "light", "dark"] as const).map((key) => (
              <button
                type="button"
                key={key}
                disabled={busy}
                aria-pressed={app.theme === key}
                onClick={() => app.setAppearance(key)}
              >
                <ThemeThumb kind={key} />
                <span>{t[key]}</span>
              </button>
            ))}
          </div>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={t.sectionWorkspace}>
        <SettingsRow setting="sendShortcut" label={t.sendShortcut}>
          <div className="keycap-picker" role="group" aria-label={t.sendShortcut}>
            {(
              [
                ["enter", false],
                ["modEnter", true],
              ] as const
            ).map(([key, withMod]) => (
              <button
                key={key}
                type="button"
                aria-pressed={draft.sendKey === key}
                disabled={busy}
                onClick={() => updateImmediate({ sendKey: key })}
              >
                {withMod && <kbd>⌘</kbd>}
                <kbd>↵</kbd>
                <span>{t.send}</span>
              </button>
            ))}
          </div>
        </SettingsRow>

        <SettingsRow setting="expandTools" label={t.expandTools}>
          <button
            type="button"
            className="toggle"
            role="switch"
            aria-label={t.expandTools}
            aria-checked={draft.expandTools}
            disabled={busy}
            onClick={() => updateImmediate({ expandTools: !draft.expandTools })}
          >
            <span />
          </button>
        </SettingsRow>

        <SettingsRow setting="terminalShell" label={t.terminalShell} htmlFor={`${idPrefix}-shell`}>
          <select
            id={`${idPrefix}-shell`}
            name="terminalShell"
            value={draft.terminalShell}
            disabled={busy}
            onChange={(e) => updateImmediate({ terminalShell: e.target.value })}
          >
            {state.shells.map((opt) => (
              <option key={opt.id || "default"} value={opt.id}>
                {opt.id ? opt.label : t.followSystem}
              </option>
            ))}
          </select>
        </SettingsRow>

        <SettingsRow
          setting="terminalFontSize"
          label={t.terminalFontSize}
          htmlFor={`${idPrefix}-fontsize`}
        >
          <code className="term-sample" style={{ fontSize: `${draft.terminalFontSize}px` }}>
            $ kipivo · {draft.terminalFontSize}px
          </code>
          <input
            id={`${idPrefix}-fontsize`}
            type="range"
            name="terminalFontSize"
            min={10}
            max={24}
            step={1}
            value={draft.terminalFontSize}
            disabled={busy}
            onChange={(e) => updateDebounced({ terminalFontSize: Number(e.target.value) }, 280)}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup
        setting="customInstructions"
        title={
          <span className="group-title-with-tip">
            <span>{t.sectionPersonalization}</span>
            <InfoTip text={t.customInstructionsHint} />
          </span>
        }
        action={<small className="char-counter">{charCount} / 4000</small>}
      >
        <div className="settings-block">
          <textarea
            id={`${idPrefix}-instructions`}
            aria-label={t.customInstructions}
            name="customInstructions"
            rows={3}
            maxLength={4000}
            value={draft.customInstructions}
            disabled={busy}
            placeholder={t.customInstructionsPlaceholder}
            onChange={(e) => updateDebounced({ customInstructions: e.target.value }, 650, true)}
            onBlur={flushInstructions}
          />
        </div>
      </SettingsGroup>
    </div>
  );
}
