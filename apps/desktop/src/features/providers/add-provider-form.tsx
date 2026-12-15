import { useState } from "react";
import { sqliteDev } from "../../lib/dev-storage";
import type { SaveProviderInput } from "../../mygo.gen";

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
    <fieldset className="grid gap-2" disabled={busy}>
      {guided && (
        <div className="flex gap-2">
          {["OpenAI", "DeepSeek", "自定义"].map((name) => (
            <button
              key={name}
              type="button"
              className="rounded-lg border border-line bg-canvas px-3 py-2 hover:border-accent"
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
        type="text"
        value={provName}
        onChange={(event) => setProvName(event.target.value)}
        placeholder="名称（如 OpenAI / DeepSeek）"
        aria-label="模型服务名称"
        className="rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
      />
      <input
        type="url"
        value={provEndpoint}
        onChange={(event) => {
          setProvApiKey("");
          setProvEndpoint(event.target.value);
        }}
        placeholder="HTTPS Endpoint（或本机回环 HTTP）"
        aria-label="模型服务端点"
        className="rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
      />
      <div className="flex gap-2">
        <input
          type="password"
          autoComplete="off"
          value={provApiKey}
          onChange={(event) => setProvApiKey(event.target.value)}
          placeholder={
            sqliteDev ? "测试 API Key（保存到开发用 SQLite）" : "API Key（写入系统钥匙串，不落库）"
          }
          aria-label="API 密钥"
          className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
        />
        <button
          type="button"
          disabled={
            busy || !provName.trim() || !provEndpoint.trim() || (guided && !provApiKey.trim())
          }
          onClick={() => void submit()}
          className="shrink-0 rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-canvas disabled:opacity-50"
        >
          {guided ? "保存并继续" : "保存"}
        </button>
      </div>
    </fieldset>
  );
}
