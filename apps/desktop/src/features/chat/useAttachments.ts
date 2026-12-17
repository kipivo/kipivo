import { chatClient } from "./bridge";
import { useState, useEffect, useRef, type ChangeEvent } from "react";
import { formatAppError } from "../../lib/app-error";
import type { Attachment } from "../../mygo.gen";

export function useAttachments(
  selectedId: string | null,
  setBusy: (busy: boolean) => void,
  setErrorMessage: (message: string | null) => void,
  setPendingFiles: (count: number | null) => void,
) {
  const [state, setState] = useState<{ id: string | null; files: Attachment[] }>({
    id: null,
    files: [],
  });
  const selectedIdRef = useRef(selectedId);
  const attachments = state.id === selectedId ? state.files : [];
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);
  function restoreAttachments(id: string, files: Attachment[]) {
    selectedIdRef.current = id;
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
    setBusy(true);
    setErrorMessage(null);
    try {
      const content = await file.text();
      const added = await chatClient.invoke("attachment.add", {
        conversationId: targetId,
        name: file.name,
        mimeType: file.type || "text/plain",
        content,
      });
      if (selectedIdRef.current === targetId) {
        setState((prev) =>
          prev.id === targetId
            ? { id: targetId, files: [...prev.files, added] }
            : { id: targetId, files: [added] },
        );
      }
    } catch (error) {
      if (selectedIdRef.current === targetId) {
        setErrorMessage(formatAppError(error, "添加附件失败"));
      }
    } finally {
      setBusy(false);
    }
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
    setBusy(true);
    setErrorMessage(null);
    try {
      const result = await chatClient.invoke("attachment.remove", {
        conversationId: targetId,
        attachmentId,
      });
      setPendingFiles(result.pendingFiles ?? null);
      if (selectedIdRef.current === targetId) {
        setState((prev) =>
          prev.id === targetId
            ? { id: targetId, files: prev.files.filter((a) => a.id !== attachmentId) }
            : prev,
        );
      }
    } catch (error) {
      if (selectedIdRef.current === targetId) {
        setErrorMessage(formatAppError(error, "删除附件失败"));
      }
    } finally {
      setBusy(false);
    }
  }

  return { attachments, restoreAttachments, handleAttachFile, handleDeleteAttachment };
}
