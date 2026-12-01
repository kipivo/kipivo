import { subagentResult } from "@kipivo/protocol";
import { Button } from "@kipivo/ui";
import { RunBadge, useMessages } from "../shared";
import { BotMarkdown } from "./markdown";

export function SubagentResult({
  content,
  openRun,
}: {
  content: string;
  openRun?: (title: string, trigger: HTMLButtonElement) => void;
}) {
  const { t } = useMessages();
  const result = readResult(content);
  if (!result) return null;
  return (
    <div className="relative ms-3 border-s border-line ps-4 before:absolute before:start-0 before:top-5 before:w-4 before:border-t before:border-line">
      <article className="grid min-w-0 gap-2 rounded-panel border border-line bg-panel p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-muted-foreground">{t("bot.subagentResult")}</h3>
          <RunBadge status={result.status} />
        </div>
        <p className="font-semibold wrap-anywhere">
          {[result.label, result.title].filter(Boolean).join(" · ")}
        </p>
        <p className="text-xs wrap-anywhere text-muted-foreground">
          {[result.executor, result.model].filter(Boolean).join(" · ")}
        </p>
        {result.summary && <BotMarkdown content={result.summary} />}
        {openRun && (
          <Button
            size="sm"
            className="justify-self-start"
            aria-haspopup="dialog"
            onClick={(event) => openRun(result.title, event.currentTarget)}
          >
            {t("bot.runDetails")}
          </Button>
        )}
      </article>
    </div>
  );
}

function readResult(content: string) {
  try {
    return subagentResult.safeParse(JSON.parse(content)).data;
  } catch {
    return undefined;
  }
}
