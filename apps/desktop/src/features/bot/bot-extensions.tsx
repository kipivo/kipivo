import type { CoreRpcClient } from "@kipivo/client";
import type { BotMcpScope, PiActivity, PiGrant, PiSource } from "@kipivo/protocol/domain";
import { useTranslations } from "@kipivo/i18n/desktop";
import { Alert, Button } from "@kipivo/ui/web";
import { useEffect, useState } from "react";

type Props = { rpc: CoreRpcClient; scope: BotMcpScope };
type Entry = PiSource & { grant?: PiGrant };
function Extension({ rpc, scope, source, reload }: { source: Entry; reload: () => void } & Props) {
  const t = useTranslations();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"failed" | "succeeded">();
  const [grant, setGrant] = useState<PiGrant>(
    source.grant ?? {
      ...scope,
      key: source.key,
      revision: source.revision,
      allowed: [],
      skills: [],
      scheduled: false,
    },
  );
  const name =
    source.kind === "web"
      ? "Pi Web Access"
      : source.kind === "http"
        ? source.version
        : source.key.slice(4);
  async function apply(test: boolean) {
    setBusy(true);
    setStatus(undefined);
    try {
      if (test) await rpc.botMcp.probe({ ...scope, key: source.key, revision: source.revision });
      else {
        await rpc.botMcp.configure({ ...grant, confirm: true });
        reload();
      }
      setStatus("succeeded");
    } catch {
      setStatus("failed");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-2 rounded-xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold">{name}</h3>
          <span className="text-xs text-muted-foreground">
            {source.kind} · {source.kind === "http" ? source.key : source.version} ·{" "}
            {source.grant?.allowed.length || source.grant?.skills.length
              ? t("tools.piOn")
              : t("tools.piOff")}
          </span>
        </div>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void apply(true)}>
          {t("tools.piTest")}
        </Button>
      </div>
      {source.kind === "web" && <p className="text-xs text-muted-foreground">{t("tools.piWeb")}</p>}
      {source.kind === "extension" && (
        <p className="text-xs text-muted-foreground">{t("tools.piTrust")}</p>
      )}
      {(["allowed", "skills"] as const).map((k) =>
        (k === "allowed" ? source.tools : source.skills).map((item) => (
          <label key={k + item.name} className="flex items-start gap-2 py-1">
            <input
              type="checkbox"
              className="mt-1"
              disabled={busy}
              checked={grant[k].includes(item.name)}
              onChange={(e) => {
                const checked = e.currentTarget.checked;
                setGrant({
                  ...grant,
                  [k]: checked ? [...grant[k], item.name] : grant[k].filter((n) => n !== item.name),
                  scheduled: item.name === "web_search" && !checked ? false : grant.scheduled,
                });
                setStatus(undefined);
              }}
            />
            <span>
              <code>
                {k === "skills" ? "Skill · " : ""}
                {item.name}
              </code>
              <span className="block text-xs text-muted-foreground">{item.description}</span>
            </span>
          </label>
        )),
      )}
      {source.kind === "web" && grant.allowed.includes("web_search") && (
        <label className="flex items-start gap-2 text-xs">
          <input
            type="checkbox"
            disabled={busy}
            checked={grant.scheduled}
            onChange={(e) => {
              setGrant({ ...grant, scheduled: e.currentTarget.checked });
              setStatus(undefined);
            }}
          />
          {t("tools.piSchedule")}
        </label>
      )}
      <div className="flex items-center justify-end gap-2">
        {status && (
          <span role="status" className="text-xs">
            {t(`tools.${status}`)}
          </span>
        )}
        <Button size="sm" disabled={busy} onClick={() => void apply(false)}>
          {t("tools.piSave")}
        </Button>
      </div>
    </section>
  );
}
export function ExtensionCenter({ rpc, scope }: Props) {
  const t = useTranslations();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [history, setHistory] = useState<PiActivity[]>([]);
  const [revision, refresh] = useState(0);
  const [failed, setFailed] = useState(false);
  const reload = () => refresh((v) => v + 1);
  useEffect(() => {
    let live = true;
    void Promise.all([rpc.botMcp.catalog(scope), rpc.botMcp.activity(scope)])
      .then(([items, events]) => {
        if (live) {
          setEntries(items);
          setHistory(events);
          setFailed(false);
        }
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [scope, rpc, revision]);
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">{t("tools.piTitle")}</h2>
        <Button size="sm" variant="ghost" onClick={reload}>
          {t("tools.reload")}
        </Button>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{t("tools.piHow")}</p>
      {failed && <Alert tone="error">{t("tools.mcpError")}</Alert>}
      {entries
        .filter((s) => s.tools.length || s.skills.length)
        .map((source) => (
          <Extension
            key={JSON.stringify([source.key, source.revision, source.grant])}
            source={source}
            reload={reload}
            rpc={rpc}
            scope={scope}
          />
        ))}
      {history.length > 0 && (
        <details className="space-y-2 text-xs">
          <summary>{t("tools.piHistory")}</summary>
          {history.map((event) => (
            <p key={event.id}>
              {new Date(event.createdAt).toLocaleString()} · {event.key}/{event.tool} ·{" "}
              {t(`tools.${event.status}`)}
            </p>
          ))}
        </details>
      )}
    </div>
  );
}
export function ToolActivity({
  rpc,
  scope,
  requestId,
  live,
  retry,
}: Props & { requestId: string; live: boolean; retry?: () => void }) {
  const t = useTranslations();
  const [events, setEvents] = useState<PiActivity[]>([]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const { workspaceId, botId } = scope;
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const rows = await rpc.botMcp.activity({ workspaceId, botId, requestId });
        if (active) setEvents(rows);
      } catch {
        if (active && live) setFailed(true);
      }
      if (active && live) timer = setTimeout(() => void load(), 750);
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [rpc, workspaceId, botId, requestId, live, revision]);
  async function decide({ id, digest }: PiActivity, approve: boolean) {
    setBusy(true);
    setFailed(false);
    try {
      await rpc.botMcp.decide({ workspaceId, botId, id, digest, approve });
      refresh((v) => v + 1);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  if (!events.length) return null;
  return (
    <div
      className="mx-auto w-full max-w-3xl space-y-2 text-xs [overflow-wrap:anywhere]"
      aria-live="polite"
    >
      {failed && <p role="alert">{t("tools.mcpError")}</p>}
      {events.map((event) => (
        <section key={event.id} className="space-y-2 rounded-xl border p-3">
          <div className="flex flex-wrap justify-between gap-2">
            <code>
              {event.key} / {event.tool}
            </code>
            <span>{t(`tools.${event.status}`)}</span>
          </div>
          {event.sources.map((url) => (
            <p className="select-text text-muted-foreground" key={url}>
              {url}
            </p>
          ))}
          {live && event.status === "pending" && event.review && (
            <>
              <p>
                {t("tools.piReview")} · {new Date(event.expiresAt).toLocaleTimeString()}
              </p>
              <pre className="whitespace-pre-wrap rounded-lg bg-muted p-2">{event.review}</pre>
              <div className="flex justify-end gap-2">
                {[false, true].map((value) => (
                  <Button
                    key={String(value)}
                    size="sm"
                    disabled={busy}
                    variant={value ? "primary" : "secondary"}
                    onClick={() => void decide(event, value)}
                  >
                    {t(value ? "tools.piApprove" : "tools.piReject")}
                  </Button>
                ))}
              </div>
            </>
          )}
        </section>
      ))}
      {retry &&
        events.some((event) => ["failed", "expired", "cancelled"].includes(event.status)) && (
          <Button variant="secondary" size="sm" onClick={retry}>
            {t("tools.piRetry")}
          </Button>
        )}
    </div>
  );
}
