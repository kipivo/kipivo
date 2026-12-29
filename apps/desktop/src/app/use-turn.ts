import { Channel } from "mygo-runtime";
import { useLayoutEffect, useRef, useState } from "react";
import {
  Desktop,
  type FileReference,
  type ImageAttachment,
  type TaskDraft,
  type TurnEvent,
} from "../bindings.gen.js";
import { errorKey, type Locale } from "../i18n/index.js";
import { requestId } from "./request-id.js";
import { createTurnStream, updatePending, type Pending } from "./turn-stream.js";
import type { DesktopSession } from "./use-desktop-session.js";

export function useTurn({ state, action, fail, locked }: DesktopSession, locale: Locale) {
  const [pending, setPending] = useState<Pending>();
  const [stopping, setStopping] = useState(false);
  const [suggestion, setSuggestion] = useState<TaskDraft>();
  const activeTurn = useRef<ReturnType<typeof createTurnStream>>(undefined);
  useLayoutEffect(() => {
    setPending(undefined);
    setStopping(false);
    setSuggestion(undefined);
    return () => {
      activeTurn.current?.close();
      activeTurn.current = undefined;
    };
  }, [state?.account.epoch, state?.active.id]);
  async function submit(
    text: string,
    patch: boolean,
    references: FileReference[],
    retry?: number,
    activePath = "",
    images: ImageAttachment[] = [],
  ) {
    if (activeTurn.current || locked()) return false;
    let proposal: TaskDraft | undefined;
    setSuggestion(undefined);
    const initial: Pending = { question: text, answer: "", steps: [], error: "" };
    setPending(initial);
    const stream = createTurnStream({
      requestStop: Desktop.stop,
      requestSteer: Desktop.steer,
      onUpdate: (update) => {
        if (update.type === "task-draft") {
          proposal = update.draft;
          return;
        }
        setPending((before) => (before ? updatePending(before, update) : undefined));
      },
      onStopping: setStopping,
      onError: (error) => fail(errorKey(error)),
    });
    activeTurn.current = stream;
    const ok = await action(async (s) => {
      try {
        const channel = new Channel<TurnEvent>(stream.receive);
        const id = requestId();
        const result = await (
          retry === undefined
            ? Desktop.turn(
                s.revision,
                text,
                locale,
                patch,
                references,
                images,
                activePath,
                id,
                channel,
              )
            : Desktop.retryTurn(s.revision, retry, locale, id, channel)
        ).catch(async (reason) => {
          if (errorKey(reason) !== "UNKNOWN" && errorKey(reason) !== "REQUEST_UNCERTAIN")
            throw reason;
          // A lost browser reply can be recovered only from this live chat.
          return Desktop.recoverTurn(id).catch(() => {
            throw reason;
          });
        });
        if (result.messages.at(-1)?.error) proposal = undefined;
        return result;
      } finally {
        stream.finish();
      }
    });
    if (activeTurn.current !== stream) return;
    activeTurn.current = undefined;
    if (ok) setSuggestion(proposal);
    setPending(undefined);
    setStopping(false);
    return ok;
  }
  return {
    pending,
    stopping,
    submit,
    suggestion,
    dismissSuggestion: () => setSuggestion(undefined),
    stop: () => activeTurn.current?.stop(),
    steer: (text: string) => activeTurn.current?.steer(text) ?? Promise.resolve(false),
  };
}
