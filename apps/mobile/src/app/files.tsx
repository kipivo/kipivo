import { keys } from "@kipivo/client/react";
import type { RpcInput, RpcOutput } from "@kipivo/protocol";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Alert } from "react-native";
import { Attachment } from "../attachments";
import { useSession } from "../session";
import {
  Action,
  Body,
  EmptyState,
  GroupedCard,
  GroupedRow,
  LoadError,
  Pending,
  Screen,
  Section,
  useCopy,
} from "../ui";

type Item = RpcOutput["files"]["list"]["items"][number];
type Kind = RpcInput["files"]["list"]["kind"];
const filters = [
  [undefined, "files.all"],
  ["attachment", "files.attachments"],
  ["artifact_blob", "files.artifacts"],
  ["preview_asset", "files.previews"],
] as const;

export default function Files() {
  const { client, workspaceId } = useSession();
  const t = useCopy();
  const cache = useQueryClient();
  const [selected, setSelected] = useState<string>();
  const [kind, setKind] = useState<Kind>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const query = useInfiniteQuery({
    queryKey: [...keys.fileLibrary(workspaceId), kind],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      client.rpc.files.list({ workspaceId, cursor: pageParam ?? undefined, kind }, { signal }),
    getNextPageParam: (page) => page.nextCursor,
  });
  const items = query.data?.pages.flatMap(({ items }) => items) ?? [];
  const detail = items.find(({ id }) => id === selected);

  function requestDelete(file: Item) {
    Alert.alert(t("files.delete"), t("files.deleteConfirm", { name: file.filename }), [
      { text: t("files.cancel"), style: "cancel" },
      { text: t("files.delete"), style: "destructive", onPress: () => void remove(file.id) },
    ]);
  }
  async function remove(fileId: string) {
    setBusy(true);
    setFailed(false);
    try {
      await client.rpc.files.delete({ workspaceId, fileId });
      setSelected(undefined);
      await cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <GroupedCard>
        {filters.map(([value, title]) => (
          <GroupedRow
            key={title}
            title={t(title)}
            icon={value === kind ? "check" : "folder-open"}
            onPress={() => {
              setKind(value);
              setSelected(undefined);
              setFailed(false);
            }}
          />
        ))}
      </GroupedCard>
      {query.isPending ? (
        <Pending />
      ) : query.isError ? (
        <LoadError retry={query.refetch} />
      ) : items.length > 0 ? (
        <GroupedCard title={t("files.title")}>
          {items.map((file) => (
            <GroupedRow
              key={file.id}
              title={file.filename}
              detail={file.mimeType}
              icon="folder-open"
              onPress={() => {
                setSelected(file.id);
                setFailed(false);
              }}
            />
          ))}
        </GroupedCard>
      ) : (
        <EmptyState title={t("files.empty")} />
      )}
      {detail && (
        <Section title={t("files.details")}>
          <Attachment key={detail.id} id={detail.id} entry={detail} />
          <Body tone="muted">
            {t("files.digest")} {detail.sha256}
          </Body>
          <Action
            label={t("files.delete")}
            kind="secondary"
            disabled={busy}
            onPress={() => requestDelete(detail)}
          />
          {failed && <Body tone="danger">{t("files.deleteFailed")}</Body>}
        </Section>
      )}
      {query.hasNextPage && (
        <Action
          label={t("files.more")}
          kind="secondary"
          disabled={query.isFetchingNextPage}
          onPress={() => void query.fetchNextPage()}
        />
      )}
    </Screen>
  );
}
