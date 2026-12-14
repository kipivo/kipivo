import { startReplyTimer } from "../../lib/bot-timings";
import { useReplyStop } from "./use-reply-stop";
import type { CoreRpcClient } from "@kipivo/client";
import type { BotQuestion, BotTurn } from "@kipivo/protocol/domain";
import { useState } from "react";
import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
import { createBotDelivery } from "../../lib/bot-delivery";
import type { ChatModel } from "../../lib/bot-chat-model";
import {
  changeFollowUp,
  queuedQuestion,
  type FollowUp,
  type FollowUpChange,
} from "../../lib/bot-follow-up";

function createWindowDelivery() {
  try {
    return createBotDelivery(sessionStorage);
  } catch {
    return createBotDelivery();
  }
}

type Pending = Pick<BotQuestion, "requestId" | "workspaceId" | "botId"> & {
  target?: string;
  onFirst: () => void;
};

export function useBotDelivery(rpc: CoreRpcClient, userKey: string) {
  const [delivery] = useState(createWindowDelivery);
  const [store] = useState(() =>
    createStore<{ pending?: Pending; retry?: string; follow: FollowUp }>()(() => ({
      follow: { text: "" },
    })),
  );
  const pending = useStore(store, (s) => s.pending);
  const retry = useStore(store, (s) => s.retry);
  const follow = useStore(store, (s) => s.follow);
  const set = store.setState;
  const key = (botId: string, threadId?: string) =>
    `${userKey}.${botId}.${threadId ?? ""}.delivery`;
  async function send(
    initial: Omit<BotQuestion, "requestId">,
    model: ChatModel,
    mounted: { current: boolean },
    onTurn: (turn: BotTurn, nextDraft: string, startedThread: boolean) => void,
    pinForRetry: (revision: string) => void,
  ) {
    const { workspaceId, botId } = initial;
    const target = initial.autoRoute ? undefined : model.name + " · " + model.modelId;
    set({ retry: undefined });
    let question = initial;
    try {
      while (mounted.current) {
        const scope = key(botId, question.threadId);
        const request = await delivery.prepare(scope, question);
        if (!mounted.current) return false;
        if (!request) throw new Error("BOT_PREVIEW_STALE");
        const { requestId } = request;
        const timer = startReplyTimer(
          userKey,
          botId,
          requestId,
          request.autoRoute ? "auto" : model.name,
          request.fallback?.modelProfile,
        );
        const route = request.fallback ? target + " → " + request.fallback.modelProfile : target;
        set({ pending: { requestId, target: route, workspaceId, botId, onFirst: timer.onFirst } });
        const turn = await rpc.bots.ask(request).catch((error) => {
          timer.failure(error);
          if (error instanceof Error) {
            if (
              /^(BOT_MODEL_(BUSY|TIMEOUT|AUTH|QUOTA|FAILED|CHANGED)|BOT_BUDGET)$/.test(
                error.message,
              )
            )
              set({ retry: requestId });
            if (request.contextDigest && error.message === "BOT_REQUEST_CONFLICT") {
              delivery.stale(scope, requestId);
              throw new Error("BOT_PREVIEW_STALE");
            }
          }
          if (question !== initial && request.modelRevision) pinForRetry(request.modelRevision);
          throw error;
        });
        timer.success(turn.answeredBy);
        if (!mounted.current) return false;
        delivery.clear(scope, requestId);
        const next = store.getState().follow;
        set({ follow: { text: "" } });
        onTurn(turn, next.text, !request.threadId);
        const queued =
          target && queuedQuestion(next, requestId, model, initial.projectIds ?? [], turn.threadId);
        if (!queued) return true;
        question = { workspaceId, botId, uiLocale: initial.uiLocale, ...queued };
      }
      return false;
    } finally {
      set(({ follow }) => ({ pending: undefined, follow: { text: follow.text } }));
    }
  }

  const cancellation = useReplyStop(pending, async ({ workspaceId, botId, requestId }) => {
    set(({ follow }) => ({ follow: { text: follow.text } }));
    return rpc.bots.stop({ workspaceId, botId, requestId });
  });
  return {
    cancellation,
    send,
    pending,
    retry,
    follow,
    changeFollow: (change: FollowUpChange) =>
      set(({ follow }) => ({ follow: changeFollowUp(follow, change) })),
    reset() {
      set({ retry: undefined, follow: { text: "" } });
    },
    discard(botId: string, threadId?: string) {
      delivery.clear(key(botId, threadId));
      set({ retry: undefined });
    },
  };
}
