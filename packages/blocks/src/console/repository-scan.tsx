import { keys } from "@kipivo/client/react";
import { Button } from "@kipivo/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useHost, type LocalRepositoryCandidate } from "../host";
import { useMessages } from "../shared";

export function RepositoryScan({ workspaceId }: { workspaceId: string }) {
  const { scanLocalRepositories, bindScannedRepositories } = useHost();
  const { t } = useMessages();
  const cache = useQueryClient();
  const [rows, setRows] = useState<LocalRepositoryCandidate[]>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<
    "project.scanFailed" | "project.linkFailed" | "project.linkSucceeded"
  >();
  if (!scanLocalRepositories || !bindScannedRepositories) return null;
  const title = t("project.scanLocal");

  async function scan() {
    setPending(true);
    setFeedback(undefined);
    try {
      const entries = await scanLocalRepositories!(workspaceId, title);
      if (!entries) return;
      setRows(entries);
      setSelected(new Set());
    } catch {
      setFeedback("project.scanFailed");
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
      setFeedback(
        successful.size === selected.size ? "project.linkSucceeded" : "project.linkFailed",
      );
      await Promise.all([
        cache.invalidateQueries({ queryKey: keys.projects(workspaceId), exact: true }),
        ...results.flatMap(({ projectId }) =>
          projectId
            ? [cache.invalidateQueries({ queryKey: keys.bindings(workspaceId, projectId) })]
            : [],
        ),
      ]);
    } catch {
      setFeedback("project.linkFailed");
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
        <p className="text-sm text-muted-foreground">{t("project.scanNoResults")}</p>
      )}
      {!!rows?.length && (
        <ul className="grid gap-2">
          {rows.map(({ id, label, ready }) => (
            <li key={id} className="text-sm">
              <label className="flex items-baseline gap-2">
                <input
                  type="checkbox"
                  checked={selected.has(id)}
                  disabled={!ready || pending}
                  onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    setSelected((current) => {
                      const next = new Set(current);
                      if (checked) next.add(id);
                      else next.delete(id);
                      return next;
                    });
                  }}
                />
                <span className="wrap-anywhere">{label}</span>
                {!ready && (
                  <span className="text-muted-foreground">{t("project.scanUnready")}</span>
                )}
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
          {t("project.bindSelected")}
        </Button>
      )}
      {feedback && (
        <p role="status" className="text-sm">
          {t(feedback)}
        </p>
      )}
    </div>
  );
}
