import { CirclePlus, Loader2, Lock, Trash2 } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import type { Workspace } from "../../app/controller.js";
import { Desktop, type Profile, type ProviderInput } from "../../bindings.gen.js";
import { errorKey } from "../../i18n/index.js";
import { DefaultSourceButton, InfoTip, SettingsGroup, SettingsRow } from "./settings-group.js";

const CONTEXT_PRESETS = [
  { label: "32K", value: 32768 },
  { label: "128K", value: 128000 },
  { label: "200K", value: 200000 },
  { label: "1M", value: 1000000 },
] as const;

const MODEL_PROTOCOLS = {
  "openai-completions": {
    tag: "OpenAI",
    placeholder: "https://api.openai.com/v1",
    labelKey: "apiCompletions",
  },
  "openai-responses": {
    tag: "Responses",
    placeholder: "https://api.openai.com/v1",
    labelKey: "apiResponses",
  },
  "anthropic-messages": {
    tag: "Anthropic",
    placeholder: "https://api.anthropic.com",
    labelKey: "apiAnthropic",
  },
  "google-generative-ai": {
    tag: "Gemini",
    placeholder: "https://generativelanguage.googleapis.com/v1beta",
    labelKey: "apiGemini",
  },
} as const;

type ProtocolId = keyof typeof MODEL_PROTOCOLS;

const MODEL_PRESETS = [
  {
    id: "openai",
    labelKey: "presetOpenAI",
    api: "openai-responses" as ProtocolId,
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4.1",
    contextWindow: 128000,
  },
  {
    id: "anthropic",
    labelKey: "presetAnthropic",
    api: "anthropic-messages" as ProtocolId,
    baseUrl: "https://api.anthropic.com",
    model: "claude-sonnet-4-20250514",
    contextWindow: 200000,
  },
  {
    id: "gemini",
    labelKey: "presetGemini",
    api: "google-generative-ai" as ProtocolId,
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    model: "gemini-2.5-flash",
    contextWindow: 1000000,
  },
  {
    id: "deepseek",
    labelKey: "presetDeepSeek",
    api: "openai-completions" as ProtocolId,
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-flash",
    contextWindow: 1000000,
  },
  {
    id: "openrouter",
    labelKey: "presetOpenRouter",
    api: "openai-completions" as ProtocolId,
    baseUrl: "https://openrouter.ai/api/v1",
    model: "openai/gpt-4.1-mini",
    contextWindow: 128000,
  },
  {
    id: "ollama",
    labelKey: "presetOllama",
    api: "openai-completions" as ProtocolId,
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "llama3.2",
    contextWindow: 128000,
  },
] as const;

function resolveProtocol(api?: string) {
  if (api && Object.hasOwn(MODEL_PROTOCOLS, api)) {
    return MODEL_PROTOCOLS[api as ProtocolId];
  }
  return MODEL_PROTOCOLS["openai-completions"];
}

function formatCompactTokens(tokens: number) {
  if (tokens >= 1000000) return `${(tokens / 1000000).toFixed(tokens % 1000000 === 0 ? 0 : 1)}M`;
  return `${Math.round(tokens / 1000)}K`;
}

function ModelForm({ app, profile }: { app: Workspace; profile?: Profile }) {
  const { t, busy, state } = app;
  const idPrefix = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [deleting, setDeleting] = useState(false);
  const [changedAddress, setChanged] = useState(false);
  const [selectedApi, setSelectedApi] = useState(profile?.api ?? "openai-completions");
  const [webSearch, setWebSearch] = useState(!profile?.disableWebSearch);
  const initialCtx = profile?.contextWindow ?? 128000;
  const [contextWindow, setContextWindow] = useState(initialCtx);
  const [customCtx, setCustomCtx] = useState(
    !CONTEXT_PRESETS.some((item) => item.value === initialCtx),
  );
  const [probing, setProbing] = useState(false);
  const [probeLatency, setProbeLatency] = useState<number>();
  const [probeError, setProbeError] = useState<string>();
  const [advancedOpen, setAdvancedOpen] = useState(!!profile);
  const [selectedPreset, setSelectedPreset] = useState("");
  const [manualDetailsReady, setManualDetailsReady] = useState(!!profile);

  const endpointPlaceholder = resolveProtocol(selectedApi).placeholder;

  function applyPreset(preset: (typeof MODEL_PRESETS)[number]) {
    const form = formRef.current;
    if (!form) return;
    const setField = (name: string, value: string) => {
      const field = form.elements.namedItem(name);
      if (field instanceof HTMLInputElement) field.value = value;
    };
    setField("name", t[preset.labelKey]);
    setField("model", preset.model);
    setField("baseUrl", preset.baseUrl);
    setField("contextWindow", String(preset.contextWindow));
    setSelectedApi(preset.api);
    setContextWindow(preset.contextWindow);
    setCustomCtx(false);
    setSelectedPreset(preset.id);
    setManualDetailsReady(true);
    setProbeLatency(undefined);
    setProbeError(undefined);
  }

  function collect(form: HTMLFormElement, type: "save" | "test"): ProviderInput {
    const data = new FormData(form);
    const field = (name: string) => String(data.get(name) ?? "").trim();
    return {
      type,
      id: profile?.id,
      name: field("name") || field("model"),
      model: field("model"),
      baseUrl: field("baseUrl"),
      apiKey: field("apiKey"),
      contextWindow: Number(field("contextWindow")) || contextWindow,
      api: field("api") || "openai-completions",
      disableWebSearch: !webSearch,
      reasoningEffort: field("reasoningEffort") || "off",
    };
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const params = collect(form, "save");
    // Keys are write-only. Neither local storage nor component state retains one.
    (form.elements.namedItem("apiKey") as HTMLInputElement).value = "";
    setProbeLatency(undefined);
    setProbeError(undefined);
    void app.provider(params);
  }

  async function testConnection() {
    const form = formRef.current;
    if (!form || !form.reportValidity() || probing || busy) return;
    setProbing(true);
    setProbeLatency(undefined);
    setProbeError(undefined);
    app.fail(undefined);
    try {
      const result = await Desktop.testProvider(state.revision, collect(form, "test"));
      setProbeLatency(result.latencyMs);
    } catch (caught) {
      setProbeError(t.errors[errorKey(caught)]);
    } finally {
      setProbing(false);
    }
  }

  if (deleting && profile) {
    return (
      <SettingsGroup title={t.removeModel}>
        <div className="settings-block">
          <p>{t.removeModelBody}</p>
          <div className="buttons">
            <button type="button" className="secondary" onClick={() => setDeleting(false)}>
              {t.cancel}
            </button>
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() =>
                void app.provider({
                  id: profile.id,
                  model: "",
                  name: "",
                  baseUrl: "",
                  contextWindow: 0,
                  type: "remove",
                  apiKey: "",
                })
              }
            >
              {t.removeModel}
            </button>
          </div>
        </div>
      </SettingsGroup>
    );
  }

  return (
    <form ref={formRef} autoComplete="off" onSubmit={submit}>
      <SettingsGroup title={profile ? t.editModel : t.addModel}>
        {!profile && (
          <div className="quick-connect">
            <div className="quick-connect-head">
              <div>
                <strong>{t.quickConnect}</strong>
                <p>{t.quickConnectHint}</p>
              </div>
            </div>
            <div className="model-presets" role="list" aria-label={t.quickConnect}>
              {MODEL_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="model-preset"
                  data-preset={preset.id}
                  aria-pressed={selectedPreset === preset.id}
                  onClick={() => applyPreset(preset)}
                >
                  <strong>{t[preset.labelKey]}</strong>
                  <small>{preset.model}</small>
                </button>
              ))}
              <button
                type="button"
                className="model-preset custom"
                data-preset="custom"
                aria-pressed={!selectedPreset}
                onClick={() => {
                  setSelectedPreset("");
                  setAdvancedOpen(true);
                  setManualDetailsReady(false);
                }}
              >
                <strong>{t.customProvider}</strong>
                <small>{t.customProviderHint}</small>
              </button>
            </div>
          </div>
        )}

        <SettingsRow
          label={
            <span className="group-title-with-tip">
              <span>{t.apiKey}</span>
              <span className="cap-pill">
                <Lock />
                {t.localKeyBadge}
              </span>
              <InfoTip text={t.keyHint} />
            </span>
          }
          htmlFor={`${idPrefix}-key`}
        >
          <input
            id={`${idPrefix}-key`}
            name="apiKey"
            type="password"
            autoComplete="new-password"
            maxLength={4096}
            placeholder={profile?.hasKey && !changedAddress ? t.savedKey : t.apiKeyPlaceholder}
          />
        </SettingsRow>

        <details
          className="advanced-model-options"
          open={advancedOpen}
          onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
        >
          <summary>{t.advancedOptions}</summary>
          <div className="advanced-model-fields">
            <SettingsRow label={t.profileName} htmlFor={`${idPrefix}-name`}>
              <input
                id={`${idPrefix}-name`}
                name="name"
                defaultValue={profile?.name}
                maxLength={64}
                placeholder={t.profilePlaceholder}
              />
            </SettingsRow>

            <SettingsRow label={t.modelId} htmlFor={`${idPrefix}-model`}>
              <input
                id={`${idPrefix}-model`}
                name="model"
                defaultValue={profile?.model}
                maxLength={188}
                required
                spellCheck={false}
                placeholder="model-id"
                onChange={(event) => {
                  const form = event.currentTarget.form;
                  const baseUrl = form?.elements.namedItem("baseUrl");
                  setManualDetailsReady(
                    event.currentTarget.value.trim().length > 0 &&
                      baseUrl instanceof HTMLInputElement &&
                      baseUrl.value.trim().length > 0,
                  );
                }}
              />
            </SettingsRow>

            <SettingsRow label={t.endpoint} htmlFor={`${idPrefix}-url`}>
              <input
                id={`${idPrefix}-url`}
                name="baseUrl"
                defaultValue={profile?.baseUrl}
                type="url"
                spellCheck={false}
                required
                placeholder={endpointPlaceholder}
                maxLength={512}
                onChange={(e) => {
                  setChanged(e.target.value.trim().replace(/\/+$/, "") !== profile?.baseUrl);
                  const model = e.currentTarget.form?.elements.namedItem("model");
                  setManualDetailsReady(
                    e.currentTarget.value.trim().length > 0 &&
                      model instanceof HTMLInputElement &&
                      model.value.trim().length > 0,
                  );
                  setProbeLatency(undefined);
                  setProbeError(undefined);
                }}
              />
            </SettingsRow>

            <SettingsRow label={t.apiProtocol} htmlFor={`${idPrefix}-api`}>
              <select
                id={`${idPrefix}-api`}
                name="api"
                value={selectedApi}
                onChange={(event) => {
                  setSelectedApi(event.target.value);
                  setProbeLatency(undefined);
                  setProbeError(undefined);
                }}
              >
                {(Object.keys(MODEL_PROTOCOLS) as ProtocolId[]).map((protocolId) => (
                  <option key={protocolId} value={protocolId}>
                    {t[MODEL_PROTOCOLS[protocolId].labelKey]}
                  </option>
                ))}
              </select>
            </SettingsRow>

            <SettingsRow label={t.reasoningEffort} htmlFor={`${idPrefix}-effort`}>
              <select
                id={`${idPrefix}-effort`}
                name="reasoningEffort"
                defaultValue={profile?.reasoningEffort ?? "off"}
              >
                <option value="off">{t.reasoningOff}</option>
                <option value="low">{t.reasoningLow}</option>
                <option value="medium">{t.reasoningMedium}</option>
                <option value="high">{t.reasoningHigh}</option>
              </select>
            </SettingsRow>
          </div>

          <SettingsRow label={t.context}>
            <div className="context-presets">
              {CONTEXT_PRESETS.map((preset) => (
                <button
                  key={preset.value}
                  type="button"
                  aria-pressed={!customCtx && contextWindow === preset.value}
                  onClick={() => {
                    setCustomCtx(false);
                    setContextWindow(preset.value);
                  }}
                >
                  {preset.label}
                </button>
              ))}
              <button type="button" aria-pressed={customCtx} onClick={() => setCustomCtx(true)}>
                {t.customContext}
              </button>
            </div>
            {customCtx ? (
              <input
                id={`${idPrefix}-ctx`}
                aria-label={t.context}
                name="contextWindow"
                type="number"
                min={8192}
                max={2000000}
                step="1"
                required
                value={contextWindow}
                onChange={(e) => setContextWindow(Number(e.target.value) || 8192)}
                className="context-custom-input"
              />
            ) : (
              <input type="hidden" name="contextWindow" value={contextWindow} />
            )}
          </SettingsRow>
        </details>

        <SettingsRow label={t.webSearchTitle}>
          <button
            type="button"
            role="switch"
            className="toggle"
            data-test="model-web-search"
            aria-label={t.webSearchTitle}
            aria-describedby={`${idPrefix}-web-search-hint`}
            aria-checked={!state.webSearchDisabled && webSearch}
            disabled={state.webSearchDisabled || busy || probing}
            onClick={() => setWebSearch(!webSearch)}
          >
            <span />
          </button>
        </SettingsRow>

        <div className="settings-block">
          <p id={`${idPrefix}-web-search-hint`} className="footnote">
            {state.webSearchDisabled ? t.webSearchPolicyDisabled : t.modelWebSearchHint}
          </p>
          {probeLatency !== undefined && (
            <p role="status" className="footnote">
              {t.connectionOk} · {probeLatency} ms
            </p>
          )}
          {probeError && (
            <div className="error" role="alert">
              {probeError}
            </div>
          )}
          <div className="buttons">
            {profile && (
              <button
                className="muted danger-text push"
                type="button"
                disabled={busy || probing}
                onClick={() => setDeleting(true)}
              >
                <Trash2 />
                {t.removeModel}
              </button>
            )}
            <button
              className="secondary"
              type="button"
              disabled={
                busy ||
                probing ||
                (!profile && !selectedPreset && !advancedOpen && !manualDetailsReady)
              }
              aria-busy={probing || undefined}
              onClick={() => void testConnection()}
            >
              {probing && <Loader2 className="spin" />}
              {probing ? t.testingConnection : t.testConnection}
            </button>
            <button
              className="primary"
              disabled={
                busy ||
                probing ||
                (!profile && !selectedPreset && !advancedOpen && !manualDetailsReady)
              }
              type="submit"
            >
              {t.save}
            </button>
          </div>
        </div>
      </SettingsGroup>
    </form>
  );
}

export function Models({ app }: { app: Workspace }) {
  const { t, state, fail } = app;
  const [id, setId] = useState(state.profiles.find((p) => p.id === state.active.source)?.id ?? "");
  const profile = state.profiles.find((p) => p.id === id);

  return (
    <div className="settings-sections">
      {state.profiles.length > 0 && (
        <SettingsGroup
          title={t.savedModels}
          action={
            <div className="profile-list">
              <button
                className="secondary"
                type="button"
                disabled={!id}
                onClick={() => {
                  setId("");
                  fail(undefined);
                }}
              >
                <CirclePlus />
                {t.addModel}
              </button>
            </div>
          }
        >
          {state.profiles.map((p) => {
            const isSelected = p.id === id;
            const isActive = state.active.source === p.id;
            return (
              <div
                key={p.id}
                className="settings-row model-card-row"
                data-selected={isSelected || undefined}
              >
                <button
                  type="button"
                  className="model-select-btn"
                  onClick={() => {
                    setId(p.id);
                    fail(undefined);
                  }}
                >
                  <span className="model-row-title">
                    <strong>{p.name}</strong>
                    <span className="cap-pill">{resolveProtocol(p.api).tag}</span>
                    <span className="cap-pill tabular">{formatCompactTokens(p.contextWindow)}</span>
                    {isActive && <span className="cap-pill active-pill">{t.active}</span>}
                  </span>
                  <small className="mono-value">{p.model}</small>
                </button>
                <div className="settings-row-control">
                  <DefaultSourceButton app={app} sourceId={p.id} />
                </div>
              </div>
            );
          })}
        </SettingsGroup>
      )}
      <ModelForm key={id} app={app} profile={profile} />
    </div>
  );
}
