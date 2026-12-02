import {
  framePosition,
  keys,
  sandboxFrameUri,
  sandboxKeys,
  useSandboxRoom,
} from "@kipivo/client/react";
import { Button, Input } from "@kipivo/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { SettingsTime } from "./bots/bot-settings/shared";
import { useMessages } from "./shared";
import { useConsole } from "./console";
import type { Approval } from "./bots/bot-approval-card";

const wheelStep = 480;
const scrolls = [
  ["computer.scrollUp", 0, -wheelStep],
  ["computer.scrollDown", 0, wheelStep],
  ["computer.scrollLeft", -wheelStep, 0],
  ["computer.scrollRight", wheelStep, 0],
] as const;

export default function SandboxRoom({
  approval,
  trigger,
  onClose,
}: {
  approval: Approval;
  trigger: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const cache = useQueryClient();
  const { client } = useConsole();
  const { t } = useMessages();
  const dialog = useRef<HTMLDialogElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const title = useId();
  const textId = useId();
  const [text, setText] = useState("");
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  const room = useSandboxRoom({
    rpc: client.rpc,
    approvalId: approval.id,
    approvalExpiresAt: approval.expiresAt,
    active: approval.status === "pending" && visible,
    makeLeaseId: () => crypto.randomUUID(),
  });
  const { frame, canControl, send } = room;
  const leaseId = room.lease?.leaseId;
  const [prevLeaseId, setPrevLeaseId] = useState(leaseId);
  if (leaseId !== prevLeaseId) {
    setPrevLeaseId(leaseId);
    if (!leaseId) setText("");
  }

  useEffect(() => {
    const element = dialog.current;
    const invoker = trigger.current;
    element?.showModal();
    return () => {
      element?.close();
      invoker?.focus();
    };
  }, [trigger]);

  useEffect(() => {
    function visibility() {
      const foreground = document.visibilityState === "visible";
      setVisible(foreground);
      if (!foreground) setText("");
    }
    document.addEventListener("visibilitychange", visibility);
    return () => document.removeEventListener("visibilitychange", visibility);
  }, []);

  useEffect(() => {
    const element = image.current;
    if (!element || !frame || !canControl) return;
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || !element || !frame) return;
      const bounds = element.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      event.preventDefault();
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1;
      const delta = (value: number) => Math.max(-2048, Math.min(2048, Math.round(value * factor)));
      void send({
        type: "scroll",
        ...framePosition(
          frame,
          event.clientX - bounds.left,
          event.clientY - bounds.top,
          bounds.width,
          bounds.height,
        ),
        deltaX: delta(event.deltaX),
        deltaY: delta(event.deltaY),
      });
    }
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [frame, canControl, send]);

  const status =
    approval.status !== "pending"
      ? "computer.closed"
      : room.issue
        ? (`computer.${room.issue}` as const)
        : room.lease
          ? "computer.controlling"
          : "computer.observeOnly";
  const center = frame
    ? { x: Math.floor(frame.width / 2), y: Math.floor(frame.height / 2) }
    : { x: 0, y: 0 };

  return (
    <dialog
      ref={dialog}
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="fixed inset-0 m-auto max-h-[calc(100dvh-1.5rem)] w-[min(56rem,calc(100%-1.5rem))] max-w-none overflow-auto overscroll-contain rounded-panel border border-border bg-popover text-popover-foreground backdrop:overflow-hidden backdrop:bg-black/55 backdrop:overscroll-contain"
    >
      <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-border bg-popover px-4 py-3 sm:px-5">
        <h2 id={title} className="text-base font-semibold">
          {t("computer.room")}
        </h2>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {t("computer.closeRoom")}
        </Button>
      </header>
      <div className="grid gap-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p role="status" className="text-sm font-medium">
              {t(status)}
            </p>
            {room.lease && (
              <p className="text-sm text-muted-foreground">
                {t("computer.until")} <SettingsTime value={room.lease.expiresAt} />
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {room.lease ? (
              <>
                <Button size="sm" disabled={!room.canManageLease} onClick={() => void room.renew()}>
                  {t("computer.renew")}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!room.canManageLease}
                  onClick={() => {
                    setText("");
                    void room.release().then((ok) => {
                      if (!ok) return;
                      onClose();
                      void cache.invalidateQueries({
                        queryKey: keys.workspace(approval.workspaceId),
                      });
                    });
                  }}
                >
                  {t("computer.release")}
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="primary"
                disabled={!room.canTakeover}
                onClick={() => void room.takeOver()}
              >
                {t("computer.acquire")}
              </Button>
            )}
          </div>
        </div>
        {room.lease && <p className="text-sm text-muted-foreground">{t("computer.leaveHint")}</p>}
        {!!room.error && !room.issue && (
          <p role="alert" className="text-sm text-destructive">
            {t("computer.inputError")}
          </p>
        )}
        <div className="grid min-h-36 place-items-center overflow-hidden rounded-panel border border-border bg-muted">
          {frame ? (
            <img
              ref={image}
              src={sandboxFrameUri(frame)}
              width={frame.width}
              height={frame.height}
              alt={t("computer.screen")}
              draggable={false}
              className={`h-auto max-h-[50dvh] w-auto max-w-full select-none ${canControl ? "cursor-crosshair" : ""}`}
              onClick={(event) => {
                if (!canControl) return;
                const bounds = event.currentTarget.getBoundingClientRect();
                void send({
                  type: "click",
                  ...framePosition(
                    frame,
                    event.clientX - bounds.left,
                    event.clientY - bounds.top,
                    bounds.width,
                    bounds.height,
                  ),
                });
              }}
            />
          ) : approval.status === "pending" && !room.issue ? (
            <p role="status" className="p-4 text-sm text-muted-foreground">
              {t(room.screenError ? "computer.screenError" : "computer.screenLoading")}
            </p>
          ) : null}
        </div>
        <form
          className="grid gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canControl || !text) return;
            const input = text;
            setText("");
            void send({ type: "type", text: input });
          }}
        >
          <label htmlFor={textId} className="text-sm font-medium">
            {t("computer.remoteText")}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id={textId}
              type="password"
              autoComplete="off"
              maxLength={2000}
              disabled={!canControl}
              value={canControl || room.lease ? text : ""}
              onChange={(event) => setText(event.target.value)}
              className="flex-1 basis-40"
            />
            <Button type="submit" size="sm" disabled={!canControl || !text}>
              {t("computer.sendText")}
            </Button>
          </div>
        </form>
        <fieldset className="min-w-0" disabled={!canControl}>
          <legend className="mb-1 text-sm font-medium">{t("computer.keys")}</legend>
          <div className="flex flex-wrap gap-1">
            {sandboxKeys.map((key) => (
              <Button key={key} size="sm" onClick={() => void send({ type: "key", key })}>
                {t(`computer.key.${key}`)}
              </Button>
            ))}
          </div>
        </fieldset>
        <fieldset className="min-w-0" disabled={!canControl}>
          <legend className="mb-1 text-sm font-medium">{t("computer.scroll")}</legend>
          <div className="flex flex-wrap gap-1">
            {scrolls.map(([label, deltaX, deltaY]) => (
              <Button
                key={label}
                size="sm"
                onClick={() => void send({ type: "scroll", ...center, deltaX, deltaY })}
              >
                {t(label)}
              </Button>
            ))}
            <Button size="sm" onClick={() => void send({ type: "click", ...center })}>
              {t("computer.clickCenter")}
            </Button>
          </div>
        </fieldset>
      </div>
    </dialog>
  );
}
