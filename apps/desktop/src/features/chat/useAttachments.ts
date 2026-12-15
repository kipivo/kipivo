import { useState, useEffect, type ChangeEvent } from "react";
import { Chat, type Attachment } from "../../mygo.gen";

export function useAttachments(
  selectedId: string | null,
  setBusy: (busy: boolean) => void,
  setErrorMessage: (message: string | null) => void,
  refreshCleanup: () => Promise<void>,
) {
  const [state, setState] = useState<{ id: string | null; files: Attachment[] }>({
    id: null,
    files: [],
  });
  const attachments = state.id === selectedId ? state.files : [];
  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    Chat.listAttachments(selectedId).then(
      (list) => {
        if (!active) return;
        setState({ id: selectedId, files: list ?? [] });
      },
      () => {
        if (!active) return;
        setState({ id: selectedId, files: [] });
        setErrorMessage("无法读取当前对话的附件。");
      },
    );
    return () => {
      active = false;
    };
  }, [selectedId, setErrorMessage]);

  async function handleAttachFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !selectedId) return;
    if (file.size === 0 || file.size > 256 * 1024) {
      setErrorMessage("仅支持 256 KB 以内的非空文本附件");
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    try {
      const content = await file.text();
      const added = await Chat.addTextAttachment({
        conversationId: selectedId,
        name: file.name,
        mimeType: file.type || "text/plain",
        content,
      });
      setState({ id: selectedId, files: [...attachments, added] });
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "添加附件失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteAttachment(attachmentId: string) {
    if (!selectedId) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const file = attachments.find((a) => a.id === attachmentId);
      if (
        !file ||
        !window.confirm("移除附件「" + file.name + "」？不再用于后续对话，原始文件会保留。")
      )
        return;
      await Chat.deleteAttachment(selectedId, attachmentId);
      await refreshCleanup();
      setState({ id: selectedId, files: attachments.filter((a) => a.id !== attachmentId) });
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "删除附件失败");
    } finally {
      setBusy(false);
    }
  }

  return { attachments, handleAttachFile, handleDeleteAttachment };
}
