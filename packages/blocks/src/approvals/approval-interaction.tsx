import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { RpcInput, RpcOutput } from "@kipivo/protocol";
import { Button, Textarea } from "@kipivo/ui";
import { ToolCallCard } from "@kipivo/ui/components/agent";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useConsole } from "../console/context";
import { BotMarkdown } from "@kipivo/diff/markdown";

type Approval = RpcOutput["approvals"]["get"];
type Decision = Omit<RpcInput["approvals"]["decide"], "approvalId">;

export function ApprovalEvidence({ approval }: { approval: Approval }) {
  const { t } = useLocale();
  const { context, patchPreview, patchTruncated, planMarkdown } = approval.payload;
  const { client } = useConsole();
  const ws = approval.workspaceId;
  const enabled = !!approval.runId && !!(approval.payload.acceptsNote || context || planMarkdown);
  const run = useQuery({ ...client.queries.run(ws, approval.runId ?? approval.id), enabled });
  const projects = useQuery({ ...client.queries.projects(ws), enabled });
  const runners = useQuery({ ...client.queries.runners(ws), enabled });
  const project = projects.data?.find(({ id }) => id === run.data?.projectId);
  const runner = runners.data?.find(({ id }) => id === run.data?.runnerId);
  return (
    <>
      {(project || runner) && (
        <p className="mt-2 text-xs text-muted-foreground">
          {[project?.name, runner?.name].filter(Boolean).join(" · ")}
        </p>
      )}
      {context && (
        <dl className="mt-3 grid gap-2 text-sm">
          {context.lastUserPrompt && (
            <div>
              <dt className="font-medium">{t(m.approvalLastPrompt)}</dt>
              <dd className="whitespace-pre-wrap break-words">{context.lastUserPrompt}</dd>
            </div>
          )}
          {context.agentExcerpt && (
            <div>
              <dt className="font-medium">{t(m.approvalAgentContext)}</dt>
              <dd className="whitespace-pre-wrap break-words">{context.agentExcerpt}</dd>
            </div>
          )}
        </dl>
      )}
      {patchPreview !== undefined && (
        <div className="mt-3">
          <ToolCallCard label={t(m.approvalPatchPreview)}>
            <pre className="max-h-80 overflow-auto text-xs">
              <code>{patchPreview}</code>
            </pre>
            {patchTruncated && (
              <p className="mt-2 text-sm text-warning">{t(m.reviewTruncatedBody)}</p>
            )}
          </ToolCallCard>
        </div>
      )}
      {planMarkdown && (
        <div className="mt-3">
          <BotMarkdown content={planMarkdown} plan />
        </div>
      )}
      {approval.note && <p className="mt-2 whitespace-pre-wrap text-sm">{approval.note}</p>}
    </>
  );
}

export function AnswerApproval({
  approval,
  busy,
  submit,
}: {
  approval: Approval;
  busy: boolean;
  submit: (answer: Decision) => void;
}) {
  const { t } = useLocale();
  const noteId = useId();
  const [note, setNote] = useState("");
  const [answers, setAnswers] = useState<NonNullable<Decision["answers"]>>({});
  if (approval.kind === "plan_review") {
    return (
      <div className="grid gap-2">
        <label htmlFor={noteId} className="text-sm">
          {t(m.approvalNote)}
        </label>
        <Textarea
          id={noteId}
          maxLength={4096}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          disabled={busy}
        />
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => submit({ decision: "approve", note: note.trim() || undefined })}
          >
            {t(m.approvalGo)}
          </Button>
          <Button
            size="sm"
            disabled={busy || !note.trim()}
            onClick={() => submit({ decision: "reject", note: note.trim() })}
          >
            {t(m.approvalRevisePlan)}
          </Button>
        </div>
      </div>
    );
  }
  const questions = approval.payload.questions ?? [];
  return (
    <div className="grid gap-3">
      {questions.map((question) => {
        const selected = answers[question.id];
        return (
          <fieldset key={question.id} className="grid min-w-0 gap-2">
            <legend className="mb-1 text-sm font-medium">{question.prompt}</legend>
            {question.options.map((option) => {
              const options = Array.isArray(selected) ? selected : [];
              const checked = options.includes(option.id);
              return (
                <label
                  key={option.id}
                  className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2 rounded-control border border-border p-2 text-sm"
                >
                  <input
                    type={question.multiSelect ? "checkbox" : "radio"}
                    name={`${noteId}-${question.id}`}
                    checked={checked}
                    disabled={busy}
                    onChange={() =>
                      setAnswers({
                        ...answers,
                        [question.id]: question.multiSelect
                          ? checked
                            ? options.filter((id) => id !== option.id)
                            : [...options, option.id]
                          : [option.id],
                      })
                    }
                  />
                  <span>
                    {option.label}
                    {option.description && (
                      <span className="block text-muted-foreground">{option.description}</span>
                    )}
                    {option.preview && (
                      <pre className="mt-1 max-h-40 overflow-auto text-xs">{option.preview}</pre>
                    )}
                  </span>
                </label>
              );
            })}
            {question.allowCustom !== false && (
              <label className="grid gap-1 text-sm">
                {t(m.approvalCustomAnswer)}
                <Textarea
                  maxLength={4096}
                  value={typeof selected === "string" ? selected : ""}
                  disabled={busy}
                  onChange={(event) =>
                    setAnswers({ ...answers, [question.id]: event.target.value })
                  }
                />
              </label>
            )}
          </fieldset>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="primary"
          disabled={
            busy ||
            !questions.length ||
            questions.some(({ id }) => {
              const selected = answers[id];
              return Array.isArray(selected) ? selected.length === 0 : !selected?.trim();
            })
          }
          onClick={() => submit({ decision: "approve", answers })}
        >
          {t(m.approvalSendAnswer)}
        </Button>
        <Button size="sm" disabled={busy} onClick={() => submit({ decision: "reject" })}>
          {t(m.approvalReject)}
        </Button>
      </div>
    </div>
  );
}
