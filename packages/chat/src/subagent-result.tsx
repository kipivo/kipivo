import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { subagentResult } from "@kipivo/protocol";
import { Button, Disclosure } from "@kipivo/ui";
import { ArrowRight01Icon, BotIcon, Icon } from "@kipivo/ui/icons";
import { RunBadge } from "@kipivo/diff/shared";
import { BotMarkdown } from "@kipivo/diff/markdown";

export function SubagentResult({
  content,
  openRun,
}: {
  content: string;
  openRun?: (title: string, trigger: HTMLButtonElement) => void;
}) {
  const { t } = useLocale();
  const result = readResult(content);
  if (!result) return null;
  const title = [result.label, result.title].filter(Boolean).join(" · ");
  return (
    <article
      className="grid min-w-0 gap-1 rounded-control border border-border px-2.5 py-2"
      aria-label={t(m.botSubagentResult)}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Icon icon={BotIcon} size={17} aria-hidden className="shrink-0 text-muted-foreground" />
        <div className="grid min-w-0 flex-1 gap-0.5">
          <p className="text-sm font-medium wrap-anywhere">{title}</p>
          <p className="text-xs wrap-anywhere text-muted-foreground">
            {[result.executor, result.model].filter(Boolean).join(" · ")}
          </p>
        </div>
        <RunBadge status={result.status} />
        {openRun && (
          <Button
            size="sm"
            variant="ghost"
            className="size-8 px-0 text-muted-foreground hover:text-foreground"
            aria-haspopup="dialog"
            aria-label={t(m.botRunDetails)}
            title={t(m.botRunDetails)}
            onClick={(event) => openRun(result.title, event.currentTarget)}
          >
            <Icon icon={ArrowRight01Icon} size={16} aria-hidden />
          </Button>
        )}
      </div>
      {result.summary && (
        <Disclosure
          summary={t(m.botSubagentSummary)}
          summaryClassName="w-fit px-1 py-1 text-xs text-muted-foreground hover:bg-muted"
          className="ms-5"
        >
          <div className="pt-1.5 text-sm leading-relaxed wrap-anywhere">
            <BotMarkdown content={result.summary} />
          </div>
        </Disclosure>
      )}
    </article>
  );
}

function readResult(content: string) {
  try {
    return subagentResult.safeParse(JSON.parse(content)).data;
  } catch {
    return undefined;
  }
}
