import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { useQuery } from "@tanstack/react-query";
import type { PromptLinkTarget } from "@kipivo/protocol";
import { Notice } from "../notice";
import { useConsole } from "./context";
import { Dispatch } from "./dispatch";

export function PromptDispatch({ link, done }: { link?: PromptLinkTarget; done?: () => void }) {
  const { t } = useLocale();
  if (!link) return <Notice>{t(m.promptLinkInvalid)}</Notice>;
  return <ResolveDraft link={link} done={done} />;
}

function ResolveDraft({ link, done }: { link: PromptLinkTarget; done?: () => void }) {
  const { client } = useConsole();
  const { t } = useLocale();
  const resolved = useQuery({
    queryKey: ["prompt-link", link],
    queryFn: () => client.rpc.projects.resolvePromptLink(link),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  if (resolved.isPending) return <Notice>{t(m.promptLinkLoading)}</Notice>;
  if (resolved.isError) return <Notice>{t(m.promptLinkInvalid)}</Notice>;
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
