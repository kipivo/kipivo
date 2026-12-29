import { Plug, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { Workspace } from "../../app/controller.js";
import { Desktop, type MCPServerInfo } from "../../bindings.gen.js";
import { SettingsGroup } from "./settings-group.js";

export function MCPServers({ app }: { app: Workspace }) {
  const { state, locale, busy } = app;
  const zh = locale === "zh-CN";
  const [servers, setServers] = useState<MCPServerInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [type, setType] = useState<"stdio" | "streamable-http">("stdio");
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");
  const [url, setURL] = useState("");
  const [errMsg, setErrMsg] = useState("");

  const refresh = useCallback(
    async (action: "list" | "reload" = "list") => {
      if (!state) return;
      setLoading(true);
      setErrMsg("");
      try {
        const list = await Desktop.mcp(state.revision, { action });
        setServers(list ?? []);
      } catch {
        setErrMsg(zh ? "加载 MCP 配置失败" : "Failed to load MCP servers");
      } finally {
        setLoading(false);
      }
    },
    [state, zh],
  );

  useEffect(() => {
    void refresh("list");
  }, [refresh]);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    if (!state) return;
    setLoading(true);
    setErrMsg("");
    try {
      const args = argsText
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const list = await Desktop.mcp(state.revision, {
        action: "save",
        name: name.trim(),
        type,
        command: type === "stdio" ? command.trim() : "",
        args: type === "stdio" ? args : [],
        url: type !== "stdio" ? url.trim() : "",
      });
      setServers(list ?? []);
      setName("");
      setCommand("");
      setArgsText("");
      setURL("");
      setAdding(false);
    } catch {
      setErrMsg(
        zh
          ? "保存失败，请检查名称和参数格式"
          : "Failed to save MCP server; check name and endpoint",
      );
    } finally {
      setLoading(false);
    }
  }

  async function onRemove(serverName: string) {
    if (!state) return;
    setLoading(true);
    setErrMsg("");
    try {
      const list = await Desktop.mcp(state.revision, { action: "remove", name: serverName });
      setServers(list ?? []);
    } catch {
      setErrMsg(zh ? "删除失败" : "Failed to remove MCP server");
    } finally {
      setLoading(false);
    }
  }

  return (
    <SettingsGroup
      setting="mcp"
      title={zh ? "MCP 服务器" : "MCP Servers"}
      action={
        <div style={{ display: "flex", gap: 6 }}>
          <button
            type="button"
            className="icon"
            title={zh ? "重新加载 MCP" : "Reload MCP servers"}
            aria-label={zh ? "重新加载 MCP" : "Reload MCP servers"}
            disabled={busy || loading}
            onClick={() => void refresh("reload")}
          >
            <RefreshCw />
          </button>
          <button
            type="button"
            className="icon"
            title={zh ? "添加 MCP 服务器" : "Add MCP server"}
            aria-label={zh ? "添加 MCP 服务器" : "Add MCP server"}
            disabled={busy || loading}
            onClick={() => setAdding((v) => !v)}
          >
            <Plus />
          </button>
        </div>
      }
    >
      {servers.length === 0 && !adding && (
        <div className="settings-block">
          <small>
            {zh
              ? "暂未配置 MCP 服务器。点击右上角 + 添加本地 stdio 或远程 HTTP MCP 工具。"
              : "No MCP servers configured. Click + to add a stdio or HTTP MCP server."}
          </small>
        </div>
      )}
      {servers.map((srv) => (
        <div className="settings-row" key={srv.name}>
          <div className="settings-row-meta">
            <div className="tool-head-line">
              <Plug size={14} />
              <strong>{srv.name}</strong>
              <span className="cap-pill">{srv.type}</span>
              {srv.connected && (
                <span className="cap-pill">
                  {zh ? `${srv.toolCount} 个工具` : `${srv.toolCount} tools`}
                </span>
              )}
            </div>
            <small>
              {srv.type === "stdio" ? [srv.command, ...(srv.args ?? [])].join(" ") : srv.url}
            </small>
          </div>
          <div className="settings-row-control">
            <button
              type="button"
              className="icon"
              aria-label={zh ? `删除 ${srv.name}` : `Remove ${srv.name}`}
              disabled={busy || loading}
              onClick={() => void onRemove(srv.name)}
            >
              <Trash2 size={14} />
            </button>
          </div>
        </div>
      ))}
      {adding && (
        <form
          className="settings-block"
          onSubmit={(e) => void onSave(e)}
          style={{ display: "flex", flexDirection: "column", gap: 8 }}
        >
          <input
            placeholder={zh ? "服务器名称（如 filesystem）" : "Server name (e.g. filesystem)"}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
          <select
            value={type}
            onChange={(e) => setType(e.target.value as "stdio" | "streamable-http")}
          >
            <option value="stdio">stdio</option>
            <option value="streamable-http">streamable-http</option>
          </select>
          {type === "stdio" ? (
            <>
              <input
                placeholder={zh ? "命令（如 npx）" : "Command (e.g. npx)"}
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                required
              />
              <input
                placeholder={zh ? "参数（空格分隔）" : "Args (space-separated)"}
                value={argsText}
                onChange={(e) => setArgsText(e.target.value)}
              />
            </>
          ) : (
            <input
              placeholder="https://mcp.example.com/mcp"
              value={url}
              onChange={(e) => setURL(e.target.value)}
              required
            />
          )}
          <div style={{ display: "flex", gap: 8 }}>
            <button type="submit" disabled={busy || loading}>
              {zh ? "保存" : "Save"}
            </button>
            <button type="button" className="secondary" onClick={() => setAdding(false)}>
              {zh ? "取消" : "Cancel"}
            </button>
          </div>
        </form>
      )}
      {errMsg && (
        <div className="settings-block">
          <small role="alert">{errMsg}</small>
        </div>
      )}
    </SettingsGroup>
  );
}
