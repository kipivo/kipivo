import { reviewCommentInput, type RpcInput, type RpcOutput } from "@kipivo/protocol";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Action, Body, Field, Section, useCopy } from "./ui";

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
  const t = useCopy();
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
    <Section title={t("review.addComment")}>
      <Body tone="muted">{filePath}</Body>
      {selection.oldPath && selection.newPath && (
        <View style={styles.actions}>
          <Action
            label={t("review.old")}
            kind={side === "old" ? "primary" : "secondary"}
            onPress={() => setSide("old")}
          />
          <Action
            label={t("review.new")}
            kind={side === "new" ? "primary" : "secondary"}
            onPress={() => setSide("new")}
          />
        </View>
      )}
      <Field
        label={t("review.lineStart")}
        keyboardType="number-pad"
        value={start}
        onChangeText={setStart}
      />
      <Field
        label={t("review.lineEnd")}
        keyboardType="number-pad"
        value={end}
        onChangeText={setEnd}
      />
      <Field
        label={t("review.commentBody")}
        multiline
        maxLength={reviewCommentInput.shape.body.maxLength ?? undefined}
        value={body}
        onChangeText={setBody}
      />
      <View style={styles.actions}>
        <Action label={t("review.cancel")} kind="secondary" onPress={onCancel} />
        <Action
          label={t("review.saveComment")}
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
  const t = useCopy();
  const renderNote = (comment: ReviewComment) => (
    <>
      <Body tone="muted">
        {comment.filePath}:{comment.lineStart}
        {comment.lineEnd !== comment.lineStart ? `–${comment.lineEnd}` : ""} ·{" "}
        {t(comment.side === "old" ? "review.old" : "review.new")}
      </Body>
      <Body>{comment.body}</Body>
    </>
  );
  return (
    <>
      {!!drafts.length && (
        <Section title={t("review.commentDrafts")}>
          {drafts.map((comment) => (
            <View key={comment.key} style={styles.note}>
              {renderNote(comment)}
              <View style={styles.actions}>
                <Action
                  kind="secondary"
                  label={t("review.editComment")}
                  onPress={() => onEdit(comment)}
                />
                <Action
                  kind="secondary"
                  label={t("review.deleteComment")}
                  onPress={() => onDelete(comment.key)}
                />
              </View>
            </View>
          ))}
        </Section>
      )}
      {!!history?.length && (
        <Section title={t("review.commentHistory")}>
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
