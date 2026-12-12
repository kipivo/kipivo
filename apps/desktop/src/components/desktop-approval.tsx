import type { CoreRpcClient } from "@kipivo/client";
import { ApprovalBanner } from "@kipivo/features/cockpit/web";
import { useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
import { useEffect, useState, type ComponentProps } from "react";

export function DesktopApproval({
  rpc,
  ...props
}: ComponentProps<typeof ApprovalBanner> & { rpc: CoreRpcClient }) {
  const t = useTranslations();
  const { workspaceId, id, digest, actionKind } = props.approval;
  const approval = props.approval.summary.startsWith(
    "Bot actions require approval for each change (",
  )
    ? { ...props.approval, summary: t("bot.once") }
    : props.approval;
  const shell = actionKind === "bash" || actionKind === "shell";
  const previewable = shell || actionKind === "edit" || actionKind === "write";
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ digest: string; value: string | null }>();
  useEffect(() => {
    if (!previewable) return;
    let stale = false;
    const done = (value: string | null) => {
      if (!stale) setResult({ digest, value });
    };
    void rpc.approvals.preview({ workspaceId, id, digest }).then(done, () => done(null));
    return () => {
      stale = true;
    };
  }, [rpc, workspaceId, id, digest, previewable, attempt]);
  if (!previewable) return <ApprovalBanner {...props} approval={approval} />;
  if (result?.digest !== digest) return <p role="status">{t("bot.syncing")}</p>;
  if (!result.value)
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <p role="alert">{t("bot.previewError")}</p>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            setResult(undefined);
            retry((v) => v + 1);
          }}
        >
          {t("common.refresh")}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            void props.onRespond(props.approval, "deny").catch(() => retry((v) => v + 1))
          }
        >
          {t("common.deny")}
        </Button>
      </div>
    );
  return (
    <ApprovalBanner
      {...props}
      approval={approval}
      preview={
        <div className="min-w-0 rounded-md bg-muted px-3 py-2">
          <p className="text-xs text-muted-foreground">
            {t(shell ? "bot.command" : "bot.proposedChanges")}
          </p>
          <pre
            dir="ltr"
            className="mt-1 max-h-40 overflow-auto font-mono text-sm whitespace-pre-wrap break-all"
          >
            {shell
              ? result.value
              : result.value.split("\n").map((line, i) => (
                  <span
                    key={i}
                    className={
                      line.startsWith("+")
                        ? "block text-green-700 dark:text-green-400"
                        : line.startsWith("-")
                          ? "block text-red-700 dark:text-red-400"
                          : "block"
                    }
                  >
                    {line}
                  </span>
                ))}
          </pre>
        </div>
      }
    />
  );
}
