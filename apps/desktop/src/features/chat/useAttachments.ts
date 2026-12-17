import { chatClient } from "./bridge";
import { useState, type ChangeEvent } from "react";
import type { Attachment } from "../../mygo.gen";
import type { ConversationSelection } from "./conversation-selection";

export function useAttachments(
  selectedId: string | null,
  selection: ConversationSelection,
  setErrorMessage: (message: string | null) => void,
  setPendingFiles: (count: number | null) => void,
) {
  const [state, setState] = useState<{ id: string | null; files: Attachment[] }>({
    id: null,
    files: [],
  });
  const attachments = state.id === selectedId ? state.files : [];
  function restoreAttachments(id: string, files: Attachment[]) {
    setState({ id, files: files ?? [] });
  }

  async function handleAttachFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    const targetId = selectedId;
    if (!file || !targetId) return;
    if (file.size === 0 || file.size > 256 * 1024) {
      setErrorMessage("仅支持 256 KB 以内的非空文本附件");
      return;
    }
    await selection.run("添加附件失败", async (view) => {
      const content = await file.text();
      if (!selection.live()) return;
      const added = await chatClient.invoke("attachment.add", {
        conversationId: targetId,
        name: file.name,
        mimeType: file.type || "text/plain",
        content,
      });
      if (view.current()) {
        setState((prev) =>
          prev.id === targetId
            ? { id: targetId, files: [...prev.files, added] }
            : { id: targetId, files: [added] },
        );
      }
    });
  }

  async function handleDeleteAttachment(attachmentId: string) {
    const targetId = selectedId;
    if (!targetId) return;
    const file = attachments.find((a) => a.id === attachmentId);
    if (
      !file ||
      !window.confirm("移除附件「" + file.name + "」？不再用于后续对话，原始文件会保留。")
    )
      return;
    await selection.run("删除附件失败", async (view) => {
      const result = await chatClient.invoke("attachment.remove", {
        conversationId: targetId,
        attachmentId,
      });
      if (!selection.live()) return;
      setPendingFiles(result.pendingFiles ?? null);
      if (view.current()) {
        setState((prev) =>
          prev.id === targetId
            ? { id: targetId, files: prev.files.filter((a) => a.id !== attachmentId) }
            : prev,
        );
      }
    });
  }

  return { attachments, restoreAttachments, handleAttachFile, handleDeleteAttachment };
}
