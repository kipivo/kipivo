import { useConsole } from "@kipivo/blocks";
import { useLocale } from "@kipivo/i18n";
import { translate } from "@kipivo/i18n/copy";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";

export function TrayReviews() {
  const { client, navigation } = useConsole();
  const locale = useLocale();
  const reviews = useQuery({
    queryKey: ["tray-reviews"],
    queryFn: () => client.rpc.runs.pendingReviews({}),
    refetchInterval: 15_000,
    refetchIntervalInBackground: true,
  });
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<string>("desktop-dispatch-review", ({ payload }) => {
          if (
            !disposed &&
            /^\/console\/workspaces\/[\da-f-]{36}\/projects\/[\da-f-]{36}\/tasks\/[\da-f-]{36}\/runs\/[\da-f-]{36}$/i.test(
              payload,
            )
          )
            void navigation.navigate(payload);
        }),
      )
      .then((cleanup) => {
        if (disposed) cleanup();
        else unlisten = cleanup;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [navigation]);
  useEffect(() => {
    if (!reviews.data) return;
    void import("@tauri-apps/api/core")
      .then(({ invoke }) =>
        invoke("desktop_tray_reviews", {
          reviews: reviews.data!.map((row) => ({
            workspace_id: row.workspaceId,
            project_id: row.projectId,
            task_id: row.taskId,
            run_id: row.runId,
            title: row.title,
            checks: translate(locale, `spotlight.checks.${row.checks}`),
          })),
        }),
      )
      .catch(() => undefined);
  }, [locale, reviews.data]);
  useEffect(
    () => () => {
      void import("@tauri-apps/api/core")
        .then(({ invoke }) => invoke("desktop_tray_reviews", { reviews: [] }))
        .catch(() => undefined);
    },
    [],
  );
  return null;
}
