import type { CoreRpcClient } from "@kipivo/client";
import type { BotQuestion, BotTurn } from "@kipivo/protocol/domain";
import { useRef, useState } from "react";
import { createBotDelivery } from "../../lib/bot-delivery";
import type { ChatModel } from "../../lib/bot-chat-model";
import {
  changeFollowUp,
  queuedQuestion,
  type FollowUp,
  type FollowUpChange,
} from "../../lib/bot-follow-up";
import { askWithProgress } from "./bot-source";

function createWindowDelivery() {
  try {
    return createBotDelivery(sessionStorage);
  } catch {
    return createBotDelivery();
  }
}

type Pending = { requestId: string; target?: string; stopping?: boolean };

export function useBotDelivery(rpc: CoreRpcClient, userKey: string) {
  const [delivery] = useState(createWindowDelivery);
  const [pending, setPending] = useState<Pending>();
  const [retry, setRetry] = useState<string>();
  const [partial, setPartial] = useState("");
  const [follow, setFollow] = useState<FollowUp>({ text: "" });
  const followRef = useRef(follow);
  const key = (botId: string, threadId?: string) =>
    `${userKey}.${botId}.${threadId ?? ""}.delivery`;
  function updateFollow(next: FollowUp) {
    followRef.current = next;
    setFollow(next);
  }

  async function send(
    initial: Omit<BotQuestion, "requestId">,
    model: ChatModel,
    mounted: { current: boolean },
    onTurn: (turn: BotTurn, nextDraft: string, startedThread: boolean) => void,
    pinForRetry: (revision: string) => void,
  ) {
    const { workspaceId, botId } = initial;
    const target = initial.autoRoute ? undefined : model.name + " · " + model.modelId;
    setRetry(undefined);
    let question = initial;
    try {
      while (mounted.current) {
        const scope = key(botId, question.threadId);
        const request = await delivery.prepare(scope, question);
        if (!mounted.current) return false;
        if (!request) throw new Error("BOT_PREVIEW_STALE");
        const { requestId } = request;
        setPending({ requestId, target });
        const turn = await askWithProgress(rpc, request, setPartial).catch((error) => {
          if (error instanceof Error) {
            if (
              /^(BOT_MODEL_(BUSY|TIMEOUT|AUTH|QUOTA|FAILED|CHANGED)|BOT_BUDGET)$/.test(
                error.message,
              )
            )
              setRetry(requestId);
            if (request.contextDigest && error.message === "BOT_REQUEST_CONFLICT") {
              delivery.stale(scope, requestId);
              throw new Error("BOT_PREVIEW_STALE");
            }
          }
          if (question !== initial && request.modelRevision) pinForRetry(request.modelRevision);
          throw error;
        });
        if (!mounted.current) return false;
        delivery.clear(scope, requestId);
        const next = followRef.current;
        updateFollow({ text: "" });
        onTurn(turn, next.text, !request.threadId);
        const queued =
          target && queuedQuestion(next, requestId, model, initial.projectIds ?? [], turn.threadId);
        if (!queued) return true;
        question = { workspaceId, botId, ...queued };
      }
      return false;
    } finally {
      if (followRef.current.after) updateFollow({ text: followRef.current.text });
      setPending(undefined);
      setPartial("");
    }
  }

  return {
    send,
    pending,
    retry,
    partial,
    follow,
    changeFollow: (change: FollowUpChange) =>
      updateFollow(changeFollowUp(followRef.current, change)),
    stop(scope: Pick<BotQuestion, "workspaceId" | "botId">) {
      if (!pending) return Promise.resolve(false);
      setPending({ ...pending, stopping: true });
      updateFollow({ text: followRef.current.text });
      return rpc.bots.stop({ ...scope, requestId: pending.requestId });
    },
    reset() {
      setRetry(undefined);
      updateFollow({ text: "" });
    },
    discard(botId: string, threadId?: string) {
      delivery.clear(key(botId, threadId));
      setRetry(undefined);
    },
  };
}
