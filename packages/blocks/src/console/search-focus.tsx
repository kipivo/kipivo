import { keys } from "@kipivo/client/react";
import { id } from "@kipivo/protocol";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useMessages } from "../shared";
import { useConsole } from "../console";

export function focusId(focus: string | undefined, kind: "message" | "memory") {
  if (!focus) return;
  const prefix = focus.includes(":") ? kind + ":" : kind + "-";
  if (focus.startsWith(prefix)) return id.safeParse(focus.slice(prefix.length)).data;
}

export function FocusedMemory({
  workspaceId,
  memoryId,
  botId,
}: {
  workspaceId: string;
  memoryId: string;
  botId?: string;
}) {
  const { client } = useConsole();
  const { t } = useMessages();
  const ref = useRef<HTMLElement>(null);
  const query = useQuery({
    queryKey: [...keys.workspace(workspaceId), "memory-search-focus", botId ?? null],
    queryFn: ({ signal }) => client.rpc.memories.list({ workspaceId, botId }, { signal }),
  });
  const result = query.data?.find(({ id }) => id === memoryId);
  useEffect(() => {
    if (result && ref.current) {
      ref.current.focus({ preventScroll: true });
      ref.current.scrollIntoView({ block: "nearest" });
    }
  }, [result]);
  return (
    <section
      ref={ref}
      tabIndex={-1}
      id={"memory-" + memoryId}
      aria-label={t("search.memory")}
      className="rounded-control border border-border bg-muted p-3"
    >
      <h2 className="font-semibold">{t("search.memory")}</h2>
      {result ? (
        <p className="mt-1 text-sm whitespace-pre-wrap wrap-anywhere">{result.content}</p>
      ) : (
        <p role="status" className="mt-1 text-sm text-muted-foreground">
          {t(query.isPending ? "palette.loading" : "palette.empty")}
        </p>
      )}
    </section>
  );
}
