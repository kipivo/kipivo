import { id, maxVoiceBytes, transcriptionResult, voiceMime } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import type { Hono } from "hono";
import { z } from "zod";
import { requireWorkspaceAccess } from "../access";
import type { Auth } from "../auth/auth";
import type { RateLimiter } from "../control-plane/rate-limit";
import { limitResponse } from "../control-plane/rate-limit";
import type { Db } from "@kipivo/db/factory";
import { integrationFetch, integrationUrl } from "../integrations/network";
import { authenticateUser } from "../rpc";
import type { accountSettings } from "../settings/account";
import { withUpload } from "../storage/upload";
import { ffmpegAudioDecoder, type AudioDecoder } from "@kipivo/agent-runtime/voice-audio";

export interface TranscriptionAdapter {
  transcribe(audio: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<string>;
}
export type VoiceOptions = {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  decoder?: AudioDecoder;
  adapter?: TranscriptionAdapter;
  fetch?: (input: string | URL, init?: RequestInit) => Promise<Response>;
};

function openAiTranscription(
  configuration: {
    apiKey: string;
    baseUrl?: string;
    model?: string;
  },
  transport?: VoiceOptions["fetch"],
): TranscriptionAdapter {
  const endpoint = integrationUrl(
    (configuration.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "") +
      "/audio/transcriptions",
  );
  return {
    async transcribe(audio, caller) {
      const signal = AbortSignal.any([caller, AbortSignal.timeout(45_000)]);
      const form = new FormData();
      form.set("model", configuration.model ?? "whisper-1");
      form.set("file", new File([audio], "voice.wav", { type: "audio/wav" }));
      const encoded = new Response(form);
      const contentType = encoded.headers.get("content-type")!;
      const body = new Uint8Array(await encoded.arrayBuffer());
      const response = await (
        transport ??
        integrationFetch(endpoint, signal, false, {
          maxRequestBytes: 4 * 1024 * 1024,
          maxResponseBytes: 96_000,
        })
      )(endpoint, {
        method: "POST",
        signal,
        redirect: "error",
        body,
        headers: {
          "Content-Type": contentType,
          Authorization: `Bearer ${configuration.apiKey}`,
        },
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Transcription provider failed");
      }
      return z.object({ text: z.string().trim().max(32_000) }).parse(await response.json()).text;
    },
  };
}

export function mountTranscription(
  app: Hono,
  db: Db,
  auth: Auth,
  limiter: RateLimiter,
  settings: ReturnType<typeof accountSettings>,
  options?: VoiceOptions,
) {
  const decoder = options?.decoder ?? ffmpegAudioDecoder();
  const configured =
    options?.adapter ??
    (options?.apiKey
      ? openAiTranscription(
          { apiKey: options.apiKey, baseUrl: options.baseUrl, model: options.model },
          options.fetch,
        )
      : undefined);
  async function available(userId: string, workspaceId: string) {
    const workspace = await requireWorkspaceAccess(db, userId, workspaceId);
    if (!decoder) return;
    if (configured) return configured;
    const byok = await settings.transcriptionCredential(workspace.ownerId, workspaceId);
    return byok && openAiTranscription({ ...byok, model: options?.model }, options?.fetch);
  }
  const noStore = { "Cache-Control": "no-store" };
  app.get("/api/transcribe", async (c) => {
    const userId = await authenticateUser(auth, c.req.raw.headers);
    const workspace = id.safeParse(c.req.query("workspaceId"));
    if (!workspace.success) throw new ORPCError("BAD_REQUEST");
    return c.json(
      { transcriptionEnabled: !!(await available(userId, workspace.data)) },
      200,
      noStore,
    );
  });
  app.post("/api/transcribe", async (c) => {
    const userId = await authenticateUser(auth, c.req.raw.headers);
    const retry = await limiter.check("files", userId);
    if (retry) return limitResponse(retry);
    const workspace = id.safeParse(c.req.query("workspaceId"));
    if (!workspace.success) throw new ORPCError("BAD_REQUEST");
    const adapter = await available(userId, workspace.data);
    if (!decoder || !adapter) return c.json({ error: "transcription_unavailable" }, 503, noStore);
    const request = c.req.raw;
    const result = await withUpload(
      request,
      maxVoiceBytes,
      async ({ path, mimeType }) => {
        const audio = await decoder(path, mimeType, request.signal).catch(() => undefined);
        if (!audio) throw new ORPCError("BAD_REQUEST");
        const validTime = transcriptionResult.safeParse({ text: "", durationMs: audio.durationMs });
        if (!validTime.success) throw new ORPCError("BAD_REQUEST");
        try {
          return transcriptionResult.parse({
            text: await adapter.transcribe(audio.wav, request.signal),
            durationMs: audio.durationMs,
          });
        } catch {
          throw new ORPCError("BAD_GATEWAY");
        }
      },
      voiceMime,
      "BAD_REQUEST",
    );
    return c.json(result, 200, noStore);
  });
}
