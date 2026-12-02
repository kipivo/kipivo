import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import { Button, Checkbox } from "@kipivo/ui";
import { Cancel01Icon, Icon } from "@kipivo/ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useHost, type LocalRepositoryCandidate } from "../host";

const feedbackMessages = {
  scanFailed: m.projectScanFailed,
  linkFailed: m.projectLinkFailed,
  linkSucceeded: m.projectLinkSucceeded,
};
type Feedback = keyof typeof feedbackMessages;

export function useRepositoryScan(workspaceId: string) {
  const { scanLocalRepositories, bindScannedRepositories } = useHost();
  const { t } = useLocale();
  const cache = useQueryClient();
  const [rows, setRows] = useState<LocalRepositoryCandidate[]>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>();
  const available = Boolean(scanLocalRepositories && bindScannedRepositories);
  const title = t(m.projectScanLocal);

  async function scan() {
    if (!scanLocalRepositories) return;
    setPending(true);
    setFeedback(undefined);
    try {
      const entries = await scanLocalRepositories(workspaceId, title);
      if (!entries) return;
      setRows(entries);
      setSelected(new Set());
    } catch {
      setFeedback("scanFailed");
    } finally {
      setPending(false);
    }
  }

  async function bind() {
    if (!bindScannedRepositories) return;
    setPending(true);
    setFeedback(undefined);
    try {
      const results = await bindScannedRepositories(workspaceId, [...selected]);
      const successful = new Set(results.filter(({ projectId }) => projectId).map(({ id }) => id));
      setRows((current) => current?.filter(({ id }) => !successful.has(id)));
      setSelected((current) => new Set([...current].filter((id) => !successful.has(id))));
      setFeedback(successful.size === selected.size ? "linkSucceeded" : "linkFailed");
      await Promise.all([
        cache.invalidateQueries({ queryKey: keys.projects(workspaceId), exact: true }),
        ...results.flatMap(({ projectId }) =>
          projectId
            ? [cache.invalidateQueries({ queryKey: keys.bindings(workspaceId, projectId) })]
            : [],
        ),
      ]);
    } catch {
      setFeedback("linkFailed");
    } finally {
      setPending(false);
    }
  }

  function toggle(id: string, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function dismiss() {
    setRows(undefined);
    setSelected(new Set());
    setFeedback(undefined);
  }

  return { available, title, rows, selected, pending, feedback, scan, bind, toggle, dismiss };
}

export function RepositoryScanResults({ scan }: { scan: ReturnType<typeof useRepositoryScan> }) {
  const { t } = useLocale();
  if (!scan.available || (scan.rows === undefined && !scan.feedback)) return null;

  return (
    <div className="grid gap-3 rounded-panel border border-border bg-card p-4 shadow-card">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold text-foreground">{scan.title}</p>
        <Button
          size="sm"
          variant="ghost"
          className="size-7 px-0 text-muted-foreground hover:text-foreground"
          aria-label={t(m.approvalCancel)}
          onClick={scan.dismiss}
        >
          <Icon icon={Cancel01Icon} size={15} aria-hidden />
        </Button>
      </div>
      {scan.rows?.length === 0 && !scan.feedback && (
        <p className="text-sm text-muted-foreground">{t(m.projectScanNoResults)}</p>
      )}
      {!!scan.rows?.length && (
        <ul className="divide-y divide-border/70">
          {scan.rows.map(({ id, label, ready }) => (
            <li key={id} className="py-2 text-sm">
              <label className="flex cursor-pointer items-center gap-2.5">
                <Checkbox
                  checked={scan.selected.has(id)}
                  disabled={!ready || scan.pending}
                  onCheckedChange={(checked) => scan.toggle(id, Boolean(checked))}
                />
                <span className="min-w-0 flex-1 wrap-anywhere">{label}</span>
                {!ready && (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {t(m.projectScanUnready)}
                  </span>
                )}
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {scan.feedback ? (
          <p
            role="status"
            className={`text-sm ${
              scan.feedback === "linkSucceeded" ? "text-success" : "text-destructive"
            }`}
          >
            {t(feedbackMessages[scan.feedback])}
          </p>
        ) : (
          <span />
        )}
        {!!scan.rows?.length && (
          <Button
            size="sm"
            variant="primary"
            onClick={() => void scan.bind()}
            disabled={scan.pending || !scan.selected.size}
          >
            {t(m.projectBindSelected)}
          </Button>
        )}
      </div>
    </div>
  );
}
