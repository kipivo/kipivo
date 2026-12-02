import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import {
  ClipboardIcon,
  Clock01Icon,
  File01Icon,
  GitPullRequestIcon,
  Icon,
  Pulse01Icon,
  Shield01Icon,
  TaskDone01Icon,
} from "@kipivo/ui/icons";

export type RoutineDraft = {
  name: string;
  cron: string;
  prompt: string;
  onlyNotifyOnChange?: boolean;
};

const templates = [
  {
    id: "daily-digest",
    icon: GitPullRequestIcon,
    tone: "bg-warning/12 text-warning",
    cron: "0 9 * * 1-5",
    title: m.routineTplDailyDigestTitle,
    description: m.routineTplDailyDigestDesc,
    prompt: m.routineTplDailyDigestPrompt,
    onlyNotifyOnChange: false,
  },
  {
    id: "security-audit",
    icon: Shield01Icon,
    tone: "bg-destructive/10 text-destructive",
    cron: "0 10 * * 1",
    title: m.routineTplSecurityAuditTitle,
    description: m.routineTplSecurityAuditDesc,
    prompt: m.routineTplSecurityAuditPrompt,
    onlyNotifyOnChange: false,
  },
  {
    id: "regression-check",
    icon: TaskDone01Icon,
    tone: "bg-success/12 text-success",
    cron: "0 8 * * 1-5",
    title: m.routineTplRegressionCheckTitle,
    description: m.routineTplRegressionCheckDesc,
    prompt: m.routineTplRegressionCheckPrompt,
    onlyNotifyOnChange: true,
  },
  {
    id: "weekly-summary",
    icon: ClipboardIcon,
    tone: "bg-info/12 text-info",
    cron: "0 17 * * 5",
    title: m.routineTplWeeklySummaryTitle,
    description: m.routineTplWeeklySummaryDesc,
    prompt: m.routineTplWeeklySummaryPrompt,
    onlyNotifyOnChange: false,
  },
  {
    id: "quality-patrol",
    icon: Pulse01Icon,
    tone: "bg-warning/12 text-warning",
    cron: "0 */6 * * *",
    title: m.routineTplQualityPatrolTitle,
    description: m.routineTplQualityPatrolDesc,
    prompt: m.routineTplQualityPatrolPrompt,
    onlyNotifyOnChange: true,
  },
  {
    id: "docs-drift",
    icon: File01Icon,
    tone: "bg-accent text-accent-foreground",
    cron: "0 11 * * 3",
    title: m.routineTplDocsDriftTitle,
    description: m.routineTplDocsDriftDesc,
    prompt: m.routineTplDocsDriftPrompt,
    onlyNotifyOnChange: true,
  },
] as const;

export function RoutineWelcome({
  onSelectTemplate,
}: {
  onSelectTemplate: (draft: RoutineDraft) => void;
}) {
  const { t } = useLocale();

  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 py-10 sm:px-10 sm:py-14">
      <div className="w-full max-w-2xl">
        <div className="flex flex-col items-center text-center">
          <div className="flex size-11 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground shadow-xs">
            <Icon icon={Clock01Icon} size={22} strokeWidth={1.7} aria-hidden />
          </div>
          <h2 className="mt-4 text-lg font-semibold tracking-tight text-foreground">
            {t(m.routinesWelcomeTitle)}
          </h2>
          <p className="mt-1.5 max-w-md text-sm text-muted-foreground">
            {t(m.routinesWelcomeBody)}
          </p>
        </div>

        <div className="mt-8 grid gap-3 sm:grid-cols-2">
          {templates.map((template) => (
            <button
              key={template.id}
              type="button"
              onClick={() =>
                onSelectTemplate({
                  name: t(template.title),
                  cron: template.cron,
                  prompt: t(template.prompt),
                  onlyNotifyOnChange: template.onlyNotifyOnChange,
                })
              }
              className="group flex items-start gap-3.5 rounded-panel border border-border bg-card p-4 text-start transition-colors hover:border-foreground/20 hover:bg-muted/35 focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span
                className={`mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg ${template.tone}`}
              >
                <Icon icon={template.icon} size={16} strokeWidth={1.8} aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-foreground">
                  {t(template.title)}
                </span>
                <span className="mt-1 block line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                  {t(template.description)}
                </span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
