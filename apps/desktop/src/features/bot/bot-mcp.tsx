import type { CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import {
  botMcpEligible,
  BotMcpEndpointSchema,
  type Bot,
  type BotMcpCall,
  type BotMcpServer,
  type BotMcpInvocation,
} from "@kipivo/protocol/domain";
import { Alert, Button } from "@kipivo/ui/web";
import { useEffect, useMemo, useState } from "react";
import { botField } from "./bot-settings";

import { ExtensionCenter } from "./bot-extensions";
const blank = { serverId: "", endpoint: "", version: 0 };
export function BotMcpPane({ bot, rpc }: { bot: Bot; rpc: CoreRpcClient }) {
  const t = useTranslations();
  const scope = useMemo(
    () => ({ workspaceId: bot.workspaceId, botId: bot.id }),
    [bot.workspaceId, bot.id],
  );
  const api = rpc.botMcp;
  const [servers, setServers] = useState<BotMcpServer[]>([]);
  const [history, setHistory] = useState<BotMcpCall[]>([]);
  const [more, setMore] = useState(false);
  const [config, setConfig] = useState(blank);
  const [remove, setRemove] = useState<BotMcpServer>();
  const [input, setInput] = useState<BotMcpInvocation>();
  const [review, setReview] = useState<BotMcpCall>();
  const [result, setResult] = useState<{ call: BotMcpCall; output: string }>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.all([api.list(scope), api.history(scope)])
      .then(([list, rows]) => {
        if (live) {
          setServers(list);
          setHistory(rows);
          setMore(rows.length === 50);
        }
      })
      .catch(() => {
        if (live) setError(true);
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [api, scope]);
  async function perform(fn?: () => Promise<void>, older = false) {
    setBusy(true);
    setError(false);
    setRemove(undefined);
    setReview(undefined);
    setResult(undefined);
    try {
      await fn?.();
      const [list, rows] = await Promise.all([
        api.list(scope),
        api.history({ ...scope, before: older ? history.at(-1)?.id : undefined }),
      ]);
      setServers(list);
      setHistory(older ? [...history, ...rows] : rows);
      setMore(rows.length === 50);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  function cancel(call: BotMcpCall) {
    void perform(async () => {
      await api.cancel({ ...scope, id: call.id, digest: call.digest });
    });
  }
  return (
    <div className="mx-auto w-full max-w-2xl space-y-4 overflow-auto p-6 text-sm [overflow-wrap:anywhere]">
      <ExtensionCenter
        key={JSON.stringify([scope, servers.map((s) => s.version)])}
        scope={scope}
        rpc={rpc}
      />
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">{t("tools.mcp")}</h2>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void perform()}>
          {t("tools.reload")}
        </Button>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{t("tools.mcpHow")}</p>
      {error && (
        <Alert tone="error" className="text-xs">
          {t("tools.mcpError")}
        </Alert>
      )}
      <form
        className="space-y-3 rounded-panel border border-border bg-card p-4 shadow-xs"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy)
            void perform(async () => {
              await api.install({ ...scope, ...config, confirm: true });
              setConfig(blank);
              setInput(undefined);
            });
        }}
      >
        <label className="block">
          {t("tools.mcpId")}
          <input
            className={botField}
            value={config.serverId}
            required
            maxLength={64}
            pattern="[a-zA-Z0-9_\-]+"
            disabled={busy || config.version !== 0}
            onChange={(e) => setConfig({ ...config, serverId: e.target.value })}
          />
        </label>
        <label className="block">
          {t("tools.mcpEndpoint")}
          <input
            className={botField}
            placeholder="http://127.0.0.1:8000/mcp"
            value={config.endpoint}
            required
            maxLength={256}
            disabled={busy}
            onChange={(e) => setConfig({ ...config, endpoint: e.target.value })}
          />
        </label>
        <Button
          size="sm"
          type="submit"
          disabled={
            busy || !config.serverId || !BotMcpEndpointSchema.safeParse(config.endpoint).success
          }
        >
          {t(config.version ? "tools.mcpReplace" : "tools.mcpInstall")}
        </Button>
        {config.version !== 0 && (
          <Button size="sm" type="button" variant="ghost" onClick={() => setConfig(blank)}>
            {t("tools.cancel")}
          </Button>
        )}
      </form>
      {servers.map((server) => {
        const { serverId, version, endpoint } = server;
        const target = { ...scope, serverId, version };
        return (
          <section key={serverId} className="space-y-3 rounded-lg border border-border p-4">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="mr-auto">{serverId}</strong>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => setConfig({ serverId, version, endpoint })}
              >
                {t("tools.mcpEdit")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  if (remove !== server) return setRemove(server);
                  void perform(async () => {
                    await api.remove({ ...target, confirm: true });
                    setConfig(blank);
                    setInput(undefined);
                  });
                }}
              >
                {remove === server
                  ? `${t("tools.confirm")} · ${t("tools.remove")}`
                  : t("tools.remove")}
              </Button>
            </div>
            <code className="text-xs text-muted-foreground">{endpoint}</code>
            {!server.tools.length && <p>{t("tools.mcpEmpty")}</p>}
            {server.tools.map((tool) => {
              const allowed = server.allowed.includes(tool.name);
              return (
                <div key={tool.name} className="space-y-2 border-t border-border pt-3">
                  <strong>{tool.name}</strong>
                  <p>{tool.description}</p>
                  <code className="block text-xs text-muted-foreground">{tool.inputSchema}</code>
                  {botMcpEligible(tool) ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void perform(async () => {
                          await api.permissions({
                            ...target,
                            allowed: allowed
                              ? server.allowed.filter((n) => n !== tool.name)
                              : [...server.allowed, tool.name],
                            confirm: true,
                          });
                          setInput(undefined);
                        })
                      }
                    >
                      {t(allowed ? "tools.mcpDeny" : "tools.mcpAllow")}
                    </Button>
                  ) : (
                    <span>{t("tools.mcpLocked")}</span>
                  )}
                  {allowed && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        setInput({ ...target, tool: tool.name, args: "{}" });
                        setReview(undefined);
                        setResult(undefined);
                      }}
                    >
                      {t("tools.mcpArgs")}
                    </Button>
                  )}
                  {allowed &&
                    input?.serverId === serverId &&
                    input.version === version &&
                    input.tool === tool.name && (
                      <div className="space-y-2">
                        <label className="block">
                          {t("tools.mcpArgs")}
                          <textarea
                            rows={3}
                            maxLength={8192}
                            className={botField + " font-mono"}
                            disabled={busy || !!review}
                            value={input.args}
                            onChange={(e) => setInput({ ...input, args: e.target.value })}
                          />
                        </label>
                        {!review ? (
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() =>
                              void perform(async () => {
                                const call = await api.preview(input);
                                if (call.status === "pending") setReview(call);
                                else setResult({ call, output: "" });
                              })
                            }
                          >
                            {t("tools.mcpPreview")}
                          </Button>
                        ) : (
                          <>
                            <p>
                              {t("tools.mcpReview")}{" "}
                              {new Date(review.expiresAt).toLocaleTimeString()}
                            </p>
                            <code className="block text-xs">
                              {review.tier} · {review.endpoint} · {review.tool} · {review.digest}
                            </code>
                            <Button
                              size="sm"
                              disabled={busy}
                              onClick={() =>
                                void perform(async () => {
                                  const response = await api.invoke({
                                    ...input,
                                    id: review.id,
                                    digest: review.digest,
                                    confirm: true,
                                  });
                                  setInput(undefined);
                                  setResult(response);
                                })
                              }
                            >
                              {t("tools.mcpInvoke")}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => cancel(review)}
                            >
                              {t("tools.cancel")}
                            </Button>
                          </>
                        )}
                      </div>
                    )}
                  {result?.call.serverId === serverId && result.call.tool === tool.name && (
                    <div role="status">
                      {t(`tools.${result.call.status}`)}
                      {result.output && (
                        <pre className="max-h-60 overflow-auto whitespace-pre-wrap text-xs">
                          {result.output}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        );
      })}
      <h3 className="font-semibold">{t("tools.mcpHistory")}</h3>
      {!history.length && <p>{t("tools.noHistory")}</p>}
      {history.map((call) => (
        <div className="border-t border-border pt-2 text-xs" key={call.id}>
          <p>
            {new Date(call.createdAt).toLocaleString()} · {call.serverId}/{call.tool} · {call.tier}{" "}
            · {t(`tools.${call.status}`)}
          </p>
          <code>
            {call.endpoint} · {call.digest}
          </code>
          {call.status === "pending" && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => cancel(call)}>
              {t("tools.cancel")}
            </Button>
          )}
        </div>
      ))}
      {more && (
        <Button size="sm" disabled={busy} onClick={() => void perform(undefined, true)}>
          {t("tools.load")}
        </Button>
      )}
    </div>
  );
}
