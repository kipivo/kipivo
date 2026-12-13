import { Select, Button } from "@kipivo/ui/web";
import { botField } from "./bot-settings";

import { destinations } from "./job-destinations";
import type { JobFormState } from "./use-job-form";

export function JobSteps({
  steps,
  t,
  bots,
  patch,
  setSteps,
  locked,
  editing,
}: NonNullable<JobFormState["stepEditor"]>) {
  return (
    <>
      {" "}
      {!!steps.length && (
        <nav
          className="flex flex-wrap items-center gap-2 text-xs"
          aria-label={t("assistant.ops.stages")}
        >
          {steps.map((s) => (
            <button
              key={s.id}
              type="button"
              className="rounded-md border border-border bg-card p-2 text-left"
              onClick={(e) =>
                e.currentTarget.form
                  ?.querySelector<HTMLElement>('[data-step="' + s.id + '"] textarea')
                  ?.focus()
              }
            >
              <span className="block text-muted-foreground">
                {s.dependsOn.join(" + ") || t("assistant.ops.start")} → {s.id}
              </span>
              {bots.find((b) => b.id === s.botId)?.name} · {t(`jobs.${s.kind}`)}
            </button>
          ))}
          <span>→ {t("assistant.ops.accept")}</span>
        </nav>
      )}
      {steps.map((step, index) => {
        const target = bots.find((b) => b.id === step.botId);
        const folders = destinations(target);
        return (
          <fieldset
            data-step={step.id}
            className="space-y-2 rounded-lg border border-border p-3"
            key={step.id}
          >
            <legend className="px-1 font-medium">{step.id}</legend>
            <div className="flex flex-wrap items-center gap-2">
              <Select
                size="sm"
                aria-label={t("jobs.target")}
                className="min-w-0 flex-1"
                required
                value={step.botId}
                onChange={(nextValue) => {
                  const next = bots.find((b) => b.id === nextValue);
                  patch(step.id, {
                    botId: nextValue,
                    projectId: step.kind === "run" ? destinations(next)[0]?.id : undefined,
                  });
                }}
                options={bots.map((b) => ({
                  value: b.id,
                  label: [b.name, "·", b.modelProfile, "·", b.id.slice(-6)].join(" "),
                }))}
              />
              <Select
                size="sm"
                className="min-w-0 flex-1"
                aria-label={t("jobs.instruction")}
                value={step.kind}
                onChange={(nextValue) =>
                  patch(step.id, {
                    includeChecks: undefined,
                    kind: nextValue === "review" ? "review" : "run",
                    projectId: nextValue === "run" ? folders[0]?.id : undefined,
                  })
                }
                options={[
                  { value: "run", label: t("jobs.run") },
                  { value: "review", label: t("jobs.review") },
                ]}
              />
              <Button
                size="sm"
                type="button"
                variant="ghost"
                aria-label={t("jobs.remove")}
                onClick={() =>
                  setSteps((prev) =>
                    prev
                      .filter((s) => s.id !== step.id)
                      .map((s) => ({
                        ...s,
                        includeChecks: s.dependsOn.some((id) => id !== step.id)
                          ? s.includeChecks
                          : undefined,
                        dependsOn: s.dependsOn.filter((id) => id !== step.id),
                      })),
                  )
                }
              >
                ×
              </Button>
            </div>
            {step.kind === "run" ? (
              <Select
                size="sm"
                className="w-full"
                required
                aria-label={t("jobs.project")}
                value={step.projectId ?? ""}
                onChange={(nextValue) => patch(step.id, { projectId: nextValue })}
                options={[
                  { value: "", label: folders.length ? t("jobs.project") : t("jobs.unavailable") },
                  ...folders.map((f) => ({ value: f.id, label: f.rootPath })),
                ]}
              />
            ) : (
              <p className="text-xs text-muted-foreground">{t("jobs.reviewHelp")}</p>
            )}
            <textarea
              className={botField}
              rows={3}
              required
              maxLength={7000}
              placeholder={t("jobs.instruction")}
              aria-label={t("jobs.instruction")}
              value={step.prompt}
              onChange={(e) => patch(step.id, { prompt: e.target.value })}
            />
            {step.kind === "review" && !!step.dependsOn.length && (
              <label className="block text-xs">
                <input
                  type="checkbox"
                  checked={!!step.includeChecks}
                  onChange={(e) => patch(step.id, { includeChecks: e.target.checked })}
                />{" "}
                {t("assistant.ops.share")}
              </label>
            )}
            {(index > 0 || locked.length > 0 || (editing && steps.length > 1)) && (
              <div className="flex flex-wrap gap-2">
                {t("jobs.dependencies")}
                {[
                  ...locked,
                  ...(editing ? steps.filter((s) => s.id !== step.id) : steps.slice(0, index)),
                ].map((other) => (
                  <label key={other.id}>
                    <input
                      type="checkbox"
                      checked={step.dependsOn.includes(other.id)}
                      onChange={(e) =>
                        patch(step.id, {
                          includeChecks:
                            !e.target.checked && step.dependsOn.length === 1
                              ? undefined
                              : step.includeChecks,
                          dependsOn: e.target.checked
                            ? [...step.dependsOn, other.id]
                            : step.dependsOn.filter((id) => id !== other.id),
                        })
                      }
                    />{" "}
                    {other.id}
                  </label>
                ))}
              </div>
            )}
          </fieldset>
        );
      })}
    </>
  );
}
