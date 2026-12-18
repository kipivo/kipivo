import { useState } from "react";
import { uiButton } from "@kipivo/ui";
import { ListChecks } from "@kipivo/ui/icons";
import { formatAppError } from "../../lib/app-error";
import type { NextStepsProposal } from "../../mygo.gen";

export function NextStepsProposalCard({
  proposal,
  disabled,
  select,
  dismiss,
}: {
  proposal: NextStepsProposal;
  disabled: boolean;
  select: (step: string) => Promise<void>;
  dismiss: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function run(action: () => Promise<void>) {
    setPending(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(formatAppError(cause, "未能应用后续建议，请重新打开对话检查。"));
    } finally {
      setPending(false);
    }
  }
  return (
    <section
      aria-label="后续建议"
      className="mt-2 space-y-2 rounded-xl border border-line bg-surface px-4 py-3"
    >
      <div className="flex items-center gap-2 text-xs font-medium text-ink">
        <ListChecks size={14} className="text-brand" />
        可以继续
      </div>
      <div className="flex flex-wrap gap-2">
        {proposal.steps.map((step) => (
          <button
            key={step}
            type="button"
            className={uiButton.secondary}
            disabled={pending || disabled}
            onClick={() => void run(() => select(step))}
          >
            {step}
          </button>
        ))}
        <button
          type="button"
          className={uiButton.secondary}
          disabled={pending || disabled}
          onClick={() => void run(dismiss)}
        >
          忽略
        </button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-accent">
          {error}
        </p>
      )}
    </section>
  );
}
