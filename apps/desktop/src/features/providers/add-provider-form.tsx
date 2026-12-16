import { useState } from "react";
import { uiButton, uiField } from "@kipivo/ui";
import { sqliteDev } from "../../lib/dev-storage";
import type { SaveProviderInput } from "../../mygo.gen";

const providerInputProps = {
  autoCapitalize: "off",
  autoCorrect: "off",
  spellCheck: false,
} as const;

export function AddProviderForm({
  guided,
  busy,
  save,
}: {
  guided: boolean;
  busy: boolean;
  save: (input: SaveProviderInput) => Promise<boolean>;
}) {
  const [provName, setProvName] = useState("");
  const [provEndpoint, setProvEndpoint] = useState("https://api.openai.com/v1");
  const [provApiKey, setProvApiKey] = useState("");

  async function submit() {
    if (await save({ displayName: provName, endpoint: provEndpoint, apiKey: provApiKey })) {
      setProvName("");
      setProvApiKey("");
    }
  }
  return (
    <fieldset className="grid gap-2.5" disabled={busy}>
      {guided && (
        <div className="flex flex-wrap gap-2">
          {["OpenAI", "DeepSeek", "自定义"].map((name) => (
            <button
              key={name}
              type="button"
              className={uiButton.secondary}
              onClick={() => {
                setProvApiKey("");
                setProvName(name === "自定义" ? "" : name);
                setProvEndpoint(
                  name === "OpenAI"
                    ? "https://api.openai.com/v1"
                    : name === "DeepSeek"
                      ? "https://api.deepseek.com/v1"
                      : "",
                );
              }}
            >
              {name}
            </button>
          ))}
        </div>
      )}
      <input
        {...providerInputProps}
        type="text"
        value={provName}
        onChange={(event) => setProvName(event.target.value)}
        placeholder="名称（如 OpenAI / DeepSeek）"
        aria-label="模型服务名称"
        className={uiField}
      />
      <input
        {...providerInputProps}
        type="url"
        value={provEndpoint}
        onChange={(event) => {
          setProvApiKey("");
          setProvEndpoint(event.target.value);
        }}
        placeholder="HTTPS Endpoint（或本机回环 HTTP）"
        aria-label="模型服务端点"
        className={uiField}
      />
      <div className="flex gap-2">
        <input
          {...providerInputProps}
          type="password"
          autoComplete="off"
          value={provApiKey}
          onChange={(event) => setProvApiKey(event.target.value)}
          placeholder={
            sqliteDev ? "测试 API Key（保存到开发用 SQLite）" : "API Key（写入系统钥匙串，不落库）"
          }
          aria-label="API 密钥"
          className={uiField + " min-w-0 flex-1"}
        />
        <button
          type="button"
          disabled={
            busy || !provName.trim() || !provEndpoint.trim() || (guided && !provApiKey.trim())
          }
          onClick={() => void submit()}
          className={uiButton.primary + " shrink-0"}
        >
          {guided ? "保存并继续" : "保存"}
        </button>
      </div>
    </fieldset>
  );
}
