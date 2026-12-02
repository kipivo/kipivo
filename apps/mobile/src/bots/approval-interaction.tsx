import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ScrollView, Text } from "react-native";
import { AnswerMarkdown } from "../answer-markdown";
import { useSession } from "../session";
import { useTheme } from "../theme";
import { Action, Body, Field, Section } from "../ui";
import type { Approval, Decision } from "./decision";

export function ApprovalEvidence({ approval }: { approval: Approval }) {
  const { t } = useLocale();
  const { context, patchPreview, patchTruncated, planMarkdown } = approval.payload;
  const { client } = useSession();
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
        <Body tone="muted">{[project?.name, runner?.name].filter(Boolean).join(" · ")}</Body>
      )}
      {context?.lastUserPrompt && (
        <Section title={t(m.approvalLastPrompt)}>
          <Body>{context.lastUserPrompt}</Body>
        </Section>
      )}
      {context?.agentExcerpt && (
        <Section title={t(m.approvalAgentContext)}>
          <Body>{context.agentExcerpt}</Body>
        </Section>
      )}
      {patchPreview !== undefined && (
        <Section title={t(m.approvalPatchPreview)}>
          <Preformatted value={patchPreview} />
          {patchTruncated && <Body>{t(m.reviewTruncatedBody)}</Body>}
        </Section>
      )}
      {planMarkdown && <AnswerMarkdown content={planMarkdown} />}
      {approval.note && <Body>{approval.note}</Body>}
    </>
  );
}

function Preformatted({ value }: { value: string }) {
  const theme = useTheme();
  return (
    <ScrollView
      horizontal
      nestedScrollEnabled
      style={{ backgroundColor: theme.canvas, maxHeight: 240 }}
    >
      <Text selectable style={{ fontFamily: theme.mono, color: theme.ink, padding: 8 }}>
        {value}
      </Text>
    </ScrollView>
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
  const [note, setNote] = useState("");
  const [answers, setAnswers] = useState<NonNullable<Decision["answers"]>>({});
  if (approval.kind === "plan_review")
    return (
      <Section>
        <Field
          label={t(m.approvalNote)}
          maxLength={4096}
          value={note}
          onChangeText={setNote}
          multiline
          editable={!busy}
        />
        <Action
          disabled={busy}
          label={t(m.approvalGo)}
          onPress={() => submit({ decision: "approve", note: note.trim() || undefined })}
        />
        <Action
          kind="secondary"
          disabled={busy || !note.trim()}
          label={t(m.approvalRevisePlan)}
          onPress={() => submit({ decision: "reject", note: note.trim() })}
        />
      </Section>
    );
  const questions = approval.payload.questions ?? [];
  return (
    <Section>
      {questions.map((question) => {
        const selected = answers[question.id];
        const options = Array.isArray(selected) ? selected : [];
        return (
          <Section key={question.id} title={question.prompt}>
            {question.options.map((option) => {
              const checked = options.includes(option.id);
              return (
                <Section key={option.id}>
                  <Action
                    kind={checked ? "primary" : "secondary"}
                    label={option.label}
                    disabled={busy}
                    onPress={() =>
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
                  {option.description && <Body tone="muted">{option.description}</Body>}
                  {option.preview && <Preformatted value={option.preview} />}
                </Section>
              );
            })}
            {question.allowCustom !== false && (
              <Field
                label={t(m.approvalCustomAnswer)}
                maxLength={4096}
                value={typeof selected === "string" ? selected : ""}
                editable={!busy}
                onChangeText={(value) => setAnswers({ ...answers, [question.id]: value })}
              />
            )}
          </Section>
        );
      })}
      <Action
        label={t(m.approvalSendAnswer)}
        disabled={
          busy ||
          !questions.length ||
          questions.some(({ id }) => {
            const answer = answers[id];
            return Array.isArray(answer) ? answer.length === 0 : !answer?.trim();
          })
        }
        onPress={() => submit({ decision: "approve", answers })}
      />
      <Action
        kind="secondary"
        label={t(m.approvalReject)}
        disabled={busy}
        onPress={() => submit({ decision: "reject" })}
      />
    </Section>
  );
}
