import { Badge, Button, EmptyState, Notice, Skeleton } from "@kipivo/ui";
import { useWorkspaceNotifications } from "../console/inbox";
import { useConsole } from "../console/context";
import { useMessages } from "../shared";

export function ActivityResults({ workspaceId }: { workspaceId: string }) {
  const {
    navigation: { Link },
  } = useConsole();
  const { t, locale } = useMessages();
  const results = useWorkspaceNotifications(workspaceId);
  if (results.isPending) return <Skeleton className="h-20" />;
  if (results.isError)
    return (
      <Notice retry={() => void results.refetch()} retryLabel={t("common.tryAgain")}>
        {t("activity.loadFailed")}
      </Notice>
    );
  const rows = results.data.pages
    .flatMap(({ items }) => items)
    .filter(({ kind }) => kind === "run_completed" || kind === "run_failed");

  return (
    <div className="grid gap-3">
      {rows.length ? (
        <ul className="divide-y divide-border rounded-panel border border-border bg-card">
          {rows.map(({ id, targetPath, body, kind, createdAt }) => (
            <li key={id} className="flex flex-wrap items-start gap-2 px-4 py-3 sm:items-center">
              <Badge tone={kind === "run_failed" ? "danger" : "positive"} dot>
                {t(kind === "run_failed" ? "inbox.runFailed" : "inbox.runCompleted")}
              </Badge>
              <span className="min-w-0 flex-1 text-sm wrap-anywhere">{body}</span>
              <time dateTime={createdAt} className="text-xs text-muted-foreground tabular-nums">
                {new Date(createdAt).toLocaleString(locale)}
              </time>
              <Link
                href={targetPath}
                className="rounded-control px-2 py-1 text-sm font-semibold text-info hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              >
                {t("activity.openRun")}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState title={t("activity.noResults")} />
      )}
      {results.hasNextPage && (
        <Button
          className="w-fit"
          size="sm"
          disabled={results.isFetchingNextPage}
          onClick={() => void results.fetchNextPage()}
        >
          {t("files.more")}
        </Button>
      )}
    </div>
  );
}
