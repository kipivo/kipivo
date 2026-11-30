import type { RpcInput, RpcOutput } from "@kipivo/protocol";
import { Button, Textarea } from "@kipivo/ui";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useMessages } from "../shared";
import { useConsole } from "../console/context";
import { BotMarkdown } from "./markdown";

type Approval = RpcOutput["approvals"]["get"];
type Decision = Omit<RpcInput["approvals"]["decide"], "approvalId">;

export function ApprovalEvidence({ approval }: { approval: Approval }) {
  const { t } = useMessages();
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
              <dt className="font-medium">{t("approval.lastPrompt")}</dt>
              <dd className="whitespace-pre-wrap break-words">{context.lastUserPrompt}</dd>
            </div>
          )}
          {context.agentExcerpt && (
            <div>
              <dt className="font-medium">{t("approval.agentContext")}</dt>
              <dd className="whitespace-pre-wrap break-words">{context.agentExcerpt}</dd>
            </div>
          )}
        </dl>
      )}
      {patchPreview !== undefined && (
        <details className="mt-3 rounded-control bg-raised p-2">
          <summary className="cursor-pointer text-sm font-medium">
            {t("approval.patchPreview")}
          </summary>
          <pre className="mt-2 max-h-80 overflow-auto text-xs">
            <code>{patchPreview}</code>
          </pre>
          {patchTruncated && (
            <p className="mt-2 text-sm text-warning">{t("review.truncatedBody")}</p>
          )}
        </details>
      )}
      {planMarkdown && (
        <div className="mt-3">
          <BotMarkdown content={planMarkdown} />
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
  const { t } = useMessages();
  const noteId = useId();
  const [note, setNote] = useState("");
  const [answers, setAnswers] = useState<NonNullable<Decision["answers"]>>({});
  if (approval.kind === "plan_review") {
    return (
      <div className="grid gap-2">
        <label htmlFor={noteId} className="text-sm">
          {t("approval.note")}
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
            {t("approval.go")}
          </Button>
          <Button
            size="sm"
            disabled={busy || !note.trim()}
            onClick={() => submit({ decision: "reject", note: note.trim() })}
          >
            {t("approval.revisePlan")}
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
                  className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2 rounded-control border border-line p-2 text-sm"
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
                {t("approval.customAnswer")}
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
          {t("approval.sendAnswer")}
        </Button>
        <Button size="sm" disabled={busy} onClick={() => submit({ decision: "reject" })}>
          {t("approval.reject")}
        </Button>
      </div>
    </div>
  );
}
