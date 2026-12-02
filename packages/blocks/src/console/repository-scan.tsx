import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import { Button, Checkbox } from "@kipivo/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useHost, type LocalRepositoryCandidate } from "../host";

const feedbackMessages = {
  scanFailed: m.projectScanFailed,
  linkFailed: m.projectLinkFailed,
  linkSucceeded: m.projectLinkSucceeded,
};
type Feedback = keyof typeof feedbackMessages;

export function RepositoryScan({ workspaceId }: { workspaceId: string }) {
  const { scanLocalRepositories, bindScannedRepositories } = useHost();
  const { t } = useLocale();
  const cache = useQueryClient();
  const [rows, setRows] = useState<LocalRepositoryCandidate[]>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>();
  if (!scanLocalRepositories || !bindScannedRepositories) return null;
  const title = t(m.projectScanLocal);

  async function scan() {
    setPending(true);
    setFeedback(undefined);
    try {
      const entries = await scanLocalRepositories!(workspaceId, title);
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
    setPending(true);
    setFeedback(undefined);
    try {
      const results = await bindScannedRepositories!(workspaceId, [...selected]);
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

  return (
    <div className="grid gap-2 rounded-panel border border-border p-3">
      <Button size="sm" className="w-fit" onClick={() => void scan()} disabled={pending}>
        {title}
      </Button>
      {rows?.length === 0 && !feedback && (
        <p className="text-sm text-muted-foreground">{t(m.projectScanNoResults)}</p>
      )}
      {!!rows?.length && (
        <ul className="grid gap-2">
          {rows.map(({ id, label, ready }) => (
            <li key={id} className="text-sm">
              <label className="flex cursor-pointer items-center gap-2">
                <Checkbox
                  checked={selected.has(id)}
                  disabled={!ready || pending}
                  onCheckedChange={(checked) => {
                    setSelected((current) => {
                      const next = new Set(current);
                      if (checked) next.add(id);
                      else next.delete(id);
                      return next;
                    });
                  }}
                />
                <span className="wrap-anywhere">{label}</span>
                {!ready && <span className="text-muted-foreground">{t(m.projectScanUnready)}</span>}
              </label>
            </li>
          ))}
        </ul>
      )}
      {!!rows?.length && (
        <Button
          size="sm"
          variant="primary"
          className="w-fit"
          onClick={() => void bind()}
          disabled={pending || !selected.size}
        >
          {t(m.projectBindSelected)}
        </Button>
      )}
      {feedback && (
        <p role="status" className="text-sm">
          {t(feedbackMessages[feedback])}
        </p>
      )}
    </div>
  );
}
