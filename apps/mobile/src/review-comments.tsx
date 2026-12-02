import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { reviewCommentInput, type RpcInput, type RpcOutput } from "@kipivo/protocol";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Action, Body, Field, Section } from "./ui";

export type ReviewComment = NonNullable<RpcInput["runs"]["reject"]["inlineComments"]>[number];
export type CommentDraft = ReviewComment & { key: number };
export type CommentSelection = {
  key?: number;
  oldPath?: string;
  newPath?: string;
  comment: ReviewComment;
};

export function NativeCommentEditor({
  selection,
  onSave,
  onCancel,
}: {
  selection: CommentSelection;
  onSave: (comment: ReviewComment) => void;
  onCancel: () => void;
}) {
  const { t } = useLocale();
  const [side, setSide] = useState(selection.comment.side);
  const [start, setStart] = useState(String(selection.comment.lineStart));
  const [end, setEnd] = useState(String(selection.comment.lineEnd));
  const [body, setBody] = useState(selection.comment.body);
  const filePath = side === "old" ? selection.oldPath : selection.newPath;
  const candidate = reviewCommentInput.safeParse({
    filePath,
    side,
    lineStart: Number(start),
    lineEnd: Number(end),
    body,
  });
  return (
    <Section title={t(m.reviewAddComment)}>
      <Body tone="muted">{filePath}</Body>
      {selection.oldPath && selection.newPath && (
        <View style={styles.actions}>
          <Action
            label={t(m.reviewOld)}
            kind={side === "old" ? "primary" : "secondary"}
            onPress={() => setSide("old")}
          />
          <Action
            label={t(m.reviewNew)}
            kind={side === "new" ? "primary" : "secondary"}
            onPress={() => setSide("new")}
          />
        </View>
      )}
      <Field
        label={t(m.reviewLineStart)}
        keyboardType="number-pad"
        value={start}
        onChangeText={setStart}
      />
      <Field
        label={t(m.reviewLineEnd)}
        keyboardType="number-pad"
        value={end}
        onChangeText={setEnd}
      />
      <Field
        label={t(m.reviewCommentBody)}
        multiline
        maxLength={reviewCommentInput.shape.body.maxLength ?? undefined}
        value={body}
        onChangeText={setBody}
      />
      <View style={styles.actions}>
        <Action label={t(m.reviewCancel)} kind="secondary" onPress={onCancel} />
        <Action
          label={t(m.reviewSaveComment)}
          disabled={!candidate.success}
          onPress={() => {
            if (candidate.success) onSave(candidate.data);
          }}
        />
      </View>
    </Section>
  );
}

export function NativeCommentList({
  drafts,
  history,
  onEdit,
  onDelete,
}: {
  drafts: readonly CommentDraft[];
  history?: RpcOutput["runs"]["listReviewComments"];
  onEdit: (comment: CommentDraft) => void;
  onDelete: (key: number) => void;
}) {
  const { t } = useLocale();
  const renderNote = (comment: ReviewComment) => (
    <>
      <Body tone="muted">
        {comment.filePath}:{comment.lineStart}
        {comment.lineEnd !== comment.lineStart ? `–${comment.lineEnd}` : ""} ·{" "}
        {t(comment.side === "old" ? m.reviewOld : m.reviewNew)}
      </Body>
      <Body>{comment.body}</Body>
    </>
  );
  return (
    <>
      {!!drafts.length && (
        <Section title={t(m.reviewCommentDrafts)}>
          {drafts.map((comment) => (
            <View key={comment.key} style={styles.note}>
              {renderNote(comment)}
              <View style={styles.actions}>
                <Action
                  kind="secondary"
                  label={t(m.reviewEditComment)}
                  onPress={() => onEdit(comment)}
                />
                <Action
                  kind="secondary"
                  label={t(m.reviewDeleteComment)}
                  onPress={() => onDelete(comment.key)}
                />
              </View>
            </View>
          ))}
        </Section>
      )}
      {!!history?.length && (
        <Section title={t(m.reviewCommentHistory)}>
          {history.map((comment) => (
            <View key={comment.id} style={styles.note}>
              {renderNote(comment)}
            </View>
          ))}
        </Section>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  note: { gap: 6 },
});
