import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Badge, Button, EmptyState, Notice, Skeleton } from "@kipivo/ui";
import { useWorkspaceNotifications } from "@kipivo/blocks/chat-support";
import { useConsole } from "@kipivo/blocks";

export function ActivityResults({ workspaceId }: { workspaceId: string }) {
  const {
    navigation: { Link },
  } = useConsole();
  const { locale, t } = useLocale();
  const results = useWorkspaceNotifications(workspaceId);
  if (results.isPending) return <Skeleton className="h-20" />;
  if (results.isError)
    return (
      <Notice retry={() => void results.refetch()} retryLabel={t(m.commonTryAgain)}>
        {t(m.activityLoadFailed)}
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
                {t(kind === "run_failed" ? m.inboxRunFailed : m.inboxRunCompleted)}
              </Badge>
              <span className="min-w-0 flex-1 text-sm wrap-anywhere">{body}</span>
              <time dateTime={createdAt} className="text-xs text-muted-foreground tabular-nums">
                {new Date(createdAt).toLocaleString(locale)}
              </time>
              <Link
                href={targetPath}
                className="rounded-control px-2 py-1 text-sm font-semibold text-info hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              >
                {t(m.activityOpenRun)}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState title={t(m.activityNoResults)} />
      )}
      {results.hasNextPage && (
        <Button
          className="w-fit"
          size="sm"
          disabled={results.isFetchingNextPage}
          onClick={() => void results.fetchNextPage()}
        >
          {t(m.fileLibraryMore)}
        </Button>
      )}
    </div>
  );
}
