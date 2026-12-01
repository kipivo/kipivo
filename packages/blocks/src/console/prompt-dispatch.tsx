import { useQuery } from "@tanstack/react-query";
import type { PromptLinkTarget } from "@kipivo/protocol";
import { Notice } from "../notice";
import { useMessages } from "../shared";
import { useConsole } from "./context";
import { Dispatch } from "./dispatch";

export function PromptDispatch({ link, done }: { link?: PromptLinkTarget; done?: () => void }) {
  const { t } = useMessages();
  if (!link) return <Notice>{t("promptLink.invalid")}</Notice>;
  return <ResolveDraft link={link} done={done} />;
}

function ResolveDraft({ link, done }: { link: PromptLinkTarget; done?: () => void }) {
  const { client } = useConsole();
  const { t } = useMessages();
  const resolved = useQuery({
    queryKey: ["prompt-link", link],
    queryFn: () => client.rpc.projects.resolvePromptLink(link),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  if (resolved.isPending) return <Notice>{t("promptLink.loading")}</Notice>;
  if (resolved.isError) return <Notice>{t("promptLink.invalid")}</Notice>;
  const { workspaceId, projectId, text } = resolved.data;
  return (
    <Dispatch
      key={JSON.stringify(resolved.data)}
      workspaceId={workspaceId}
      only={projectId}
      initialPrompt={text}
      onDispatched={done}
      detached={Boolean(done)}
    />
  );
}
