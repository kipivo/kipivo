import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
import {
  BotIcon,
  CommandLineIcon,
  File01Icon,
  Folder01Icon,
  GitBranchIcon,
  Icon,
  Layout01Icon,
  PencilEdit02Icon,
  Search01Icon,
  TaskDone01Icon,
  Wrench01Icon,
} from "@kipivo/ui/icons";

type WelcomeBot = Pick<
  RpcOutput["bots"]["get"],
  "name" | "rolePrompt" | "defaultProjectId" | "defaultExecutor" | "defaultModel"
>;

type StarterSpec = {
  id: string;
  icon: typeof Search01Icon;
  title: typeof m.botStarterExploreTitle;
  prompt: typeof m.botStarterExplorePrompt;
};

const projectStarters: readonly StarterSpec[] = [
  {
    id: "explore",
    icon: Search01Icon,
    title: m.botStarterExploreTitle,
    prompt: m.botStarterExplorePrompt,
  },
  {
    id: "fix",
    icon: Wrench01Icon,
    title: m.botStarterFixTitle,
    prompt: m.botStarterFixPrompt,
  },
  {
    id: "review",
    icon: GitBranchIcon,
    title: m.botStarterReviewTitle,
    prompt: m.botStarterReviewPrompt,
  },
  {
    id: "plan",
    icon: Layout01Icon,
    title: m.botStarterPlanTitle,
    prompt: m.botStarterPlanPrompt,
  },
];

const generalStarters: readonly StarterSpec[] = [
  {
    id: "breakdown",
    icon: TaskDone01Icon,
    title: m.botStarterBreakDownTitle,
    prompt: m.botStarterBreakDownPrompt,
  },
  {
    id: "draft",
    icon: PencilEdit02Icon,
    title: m.botStarterDraftTitle,
    prompt: m.botStarterDraftPrompt,
  },
  {
    id: "summarize",
    icon: File01Icon,
    title: m.botStarterSummarizeTitle,
    prompt: m.botStarterSummarizePrompt,
  },
];

export function BotWelcome({
  bot,
  project,
  onPickPrompt,
}: {
  bot: WelcomeBot;
  project?: string;
  onPickPrompt: (prompt: string) => void;
}) {
  const { t } = useLocale();
  const hasProject = Boolean(bot.defaultProjectId);
  const starters = hasProject ? projectStarters : generalStarters;
  const runtimeLabel = bot.defaultModel || bot.defaultExecutor;
  const hint = project ? t(m.botWelcomeProjectHint, { project }) : t(m.botWelcomeGeneralHint);

  return (
    <div
      aria-label={t(m.botEmptyMessages)}
      className="mx-auto flex w-full max-w-2xl flex-col items-center gap-6 px-2 py-8 text-center sm:py-12"
    >
      <div className="flex flex-col items-center gap-3">
        <div className="flex size-11 items-center justify-center rounded-xl border border-border bg-card text-foreground shadow-card">
          <Icon icon={BotIcon} size={22} aria-hidden />
        </div>
        <div className="grid justify-items-center gap-1.5">
          <h2 className="text-lg font-semibold tracking-tight text-foreground sm:text-xl">
            {t(m.botWelcomeTitle, { name: bot.name })}
          </h2>
          {bot.rolePrompt?.trim() ? (
            <p className="line-clamp-3 max-w-[54ch] text-sm leading-relaxed wrap-anywhere text-muted-foreground">
              {bot.rolePrompt}
            </p>
          ) : (
            <p className="max-w-[54ch] text-sm leading-relaxed text-muted-foreground">{hint}</p>
          )}
        </div>
        {(project || runtimeLabel) && (
          <div className="flex flex-wrap items-center justify-center gap-1.5 text-xs text-muted-foreground">
            {project && (
              <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1">
                <Icon icon={Folder01Icon} size={13} aria-hidden className="shrink-0" />
                <span className="truncate">{project}</span>
              </span>
            )}
            {runtimeLabel && (
              <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 font-mono text-[11px]">
                <Icon icon={CommandLineIcon} size={13} aria-hidden className="shrink-0" />
                <span className="truncate">{runtimeLabel}</span>
              </span>
            )}
          </div>
        )}
      </div>

      <div className="grid w-full gap-2.5 text-left">
        <p className="text-xs font-medium text-muted-foreground">{t(m.botWelcomeStarters)}</p>
        <div
          className={
            starters.length === 3
              ? "grid w-full grid-cols-1 gap-2.5 sm:grid-cols-3"
              : "grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2"
          }
        >
          {starters.map((starter) => {
            const promptText = t(starter.prompt);
            return (
              <button
                key={starter.id}
                type="button"
                onClick={() => onPickPrompt(promptText)}
                className="group flex min-w-0 cursor-pointer flex-col items-start gap-1.5 rounded-panel border border-border bg-card p-3.5 text-left shadow-card transition-colors hover:border-ring/60 hover:bg-accent/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <span className="flex w-full min-w-0 items-center gap-2 text-sm font-medium text-foreground">
                  <Icon
                    icon={starter.icon}
                    size={15}
                    aria-hidden
                    className="shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
                  />
                  <span className="truncate">{t(starter.title)}</span>
                </span>
                <span className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                  {promptText}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
