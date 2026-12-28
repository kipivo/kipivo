import { CheckCircle2, Loader2, Search, Trash2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { Workspace } from "../../app/controller.js";
import type { WebSearchCredential } from "../../bindings.gen.js";
import { SettingsGroup } from "./settings-group.js";

export function WebSearchSettings({ app }: { app: Workspace }) {
  const { t, state, busy } = app;
  const fieldId = useId();
  const signedIn = !state.webSearchDisabled && state.account.status === "signedIn";
  const active = state.profiles.find((p) => p.id === state.active.source);
  const [credential, setCredential] = useState<WebSearchCredential>();
  const [key, setKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [notice, setNotice] = useState<"saved" | "removed">();

  useEffect(() => {
    let cancelled = false;
    setKey("");
    setNotice(undefined);
    setCredential(undefined);
    setLoadError(false);
    if (!signedIn) {
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }
    setLoading(true);
    void app
      .webSearchCredential()
      .then((result) => {
        if (cancelled) return;
        if (result === false) setLoadError(true);
        else setCredential(result);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [state.account.epoch, state.account.origin, signedIn]);

  async function save() {
    const value = key.trim();
    if (!value || saving || removing || busy) return;
    setSaving(true);
    setNotice(undefined);
    const result = await app.saveWebSearchCredential(value);
    if (result !== false) {
      setCredential(result);
      setKey("");
      setNotice("saved");
    }
    setSaving(false);
  }

  async function remove() {
    if (saving || removing || busy) return;
    setRemoving(true);
    setNotice(undefined);
    const result = await app.removeWebSearchCredential();
    if (result !== false) {
      setCredential({ configured: false });
      setKey("");
      setNotice("removed");
    }
    setRemoving(false);
  }

  if (!state.account.origin && !active?.directWebSearch && !active?.disableWebSearch) return null;

  return (
    <SettingsGroup
      setting="webSearch"
      title={
        <span className="group-title-with-tip">
          <span>{t.webSearchTitle}</span>
          <span className="settings-title-icon" aria-hidden="true">
            <Search />
          </span>
        </span>
      }
    >
      <div className="settings-block web-search-summary">
        {state.webSearchDisabled ? (
          <p role="status" data-test="web-search-unavailable">
            {t.webSearchPolicyDisabled}
          </p>
        ) : active?.disableWebSearch ? (
          <p role="status" data-test="web-search-disabled">
            {t.webSearchDisabled}
          </p>
        ) : active?.directWebSearch && (!signedIn || credential?.configured === false) ? (
          <p role="status" data-test="web-search-direct">
            {t.webSearchDirect}
          </p>
        ) : null}
        {signedIn && <p>{t.webSearchHint}</p>}
        {!state.webSearchDisabled &&
          !signedIn &&
          !active?.disableWebSearch &&
          !active?.directWebSearch && <p className="muted">{t.webSearchNeedsLogin}</p>}
        {signedIn && (
          <div className="web-search-status" role="status">
            {loading ? (
              <>
                <Loader2 className="spin" />
                <span>{t.webSearchLoading}</span>
              </>
            ) : loadError ? (
              <span role="alert">{t.webSearchCredentialUnavailable}</span>
            ) : credential?.configured ? (
              <>
                <CheckCircle2 />
                <span>
                  {t.webSearchConfigured} · ••••{credential.keyHint}
                </span>
              </>
            ) : (
              <span>{t.webSearchNotConfigured}</span>
            )}
          </div>
        )}
      </div>

      {signedIn && (
        <div className="settings-block web-search-key-form">
          <label htmlFor={fieldId}>{t.webSearchKey}</label>
          <input
            id={fieldId}
            type="password"
            autoComplete="new-password"
            value={key}
            placeholder={t.webSearchKeyPlaceholder}
            disabled={busy || loading || saving || removing}
            onChange={(event) => setKey(event.target.value)}
          />
          <div className="buttons">
            <button
              type="button"
              className="primary"
              disabled={!key.trim() || busy || loading || saving || removing}
              onClick={() => void save()}
            >
              {saving && <Loader2 className="spin" />}
              {t.saveWebSearchKey}
            </button>
            {credential?.configured && (
              <button
                type="button"
                className="danger"
                disabled={busy || loading || saving || removing}
                onClick={() => void remove()}
              >
                {removing && <Loader2 className="spin" />}
                {!removing && <Trash2 />}
                {t.removeWebSearchKey}
              </button>
            )}
          </div>
        </div>
      )}

      {notice && (
        <div className="settings-block web-search-notice" role="status">
          {notice === "saved" ? t.webSearchKeySaved : t.webSearchKeyRemoved}
        </div>
      )}
    </SettingsGroup>
  );
}
