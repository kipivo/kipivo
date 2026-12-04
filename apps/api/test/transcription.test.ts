import { expect, test } from "bun:test";
import { access } from "node:fs/promises";
import { maxVoiceBytes, maxVoiceDurationMs } from "@kipivo/protocol";
import { encodeVoiceWav, type AudioDecoder } from "@kipivo/agent-runtime/voice-audio";
import { harness, login } from "./harness";

test("decoded audio is bounded at 120 seconds and re-encoded without source metadata", () => {
  const valid = encodeVoiceWav(new Uint8Array(120 * 16_000 * 2));
  expect(valid?.durationMs).toBe(maxVoiceDurationMs);
  expect(encodeVoiceWav(new Uint8Array(120 * 16_000 * 2 + 2))).toBeUndefined();
  expect(encodeVoiceWav(new Uint8Array(1))).toBeUndefined();
  expect(new TextDecoder().decode(valid?.wav.slice(0, 4))).toBe("RIFF");
});

test("voice authorization, upload limits and cleanup precede mocked transcription", async () => {
  const paths: string[] = [];
  let decodedDuration = 900;
  let upstream = 0;
  const decoder: AudioDecoder = async (path) => {
    paths.push(path);
    expect(await Bun.file(path).text()).toBe("mock source");
    return { wav: encodeVoiceWav(new Uint8Array(32_000))!.wav, durationMs: decodedDuration };
  };
  const app = await harness({
    voice: {
      apiKey: "in-memory-fixture",
      decoder,
      fetch: async (input, init) => {
        expect(String(input)).toBe("https://api.openai.com/v1/audio/transcriptions");
        const request = new Request(String(input), init);
        expect(request.headers.get("authorization")).toBe("Bearer in-memory-fixture");
        const form = await request.formData();
        expect(form.get("model")).toBe("whisper-1");
        expect((form.get("file") as File).name).toBe("voice.wav");
        upstream += 1;
        return Response.json({ text: "  Keep this in the draft. " });
      },
    },
  });
  const disabled = await harness({ voice: { decoder } });
  try {
    const owner = await login(app.url);
    const outsider = await login(app.url);
    const endpoint = new URL(`/api/transcribe?workspaceId=${owner.workspace.id}`, app.url);
    const send = (cookie: string, type = "audio/mp4", body: BodyInit = "mock source") =>
      fetch(endpoint, { method: "POST", body, headers: { cookie, "content-type": type } });
    expect((await send("")).status).toBe(401);
    expect((await send(outsider.cookie)).status).toBe(404);
    const capability = await fetch(endpoint, { headers: { cookie: owner.cookie } });
    expect(await capability.json()).toEqual({ transcriptionEnabled: true });
    expect((await send(owner.cookie, "text/plain")).status).toBe(400);
    expect((await send(owner.cookie, "audio/wav", new Uint8Array(maxVoiceBytes + 1))).status).toBe(
      413,
    );
    const response = await send(owner.cookie);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: "Keep this in the draft.", durationMs: 900 });
    decodedDuration = maxVoiceDurationMs + 1;
    expect((await send(owner.cookie)).status).toBe(400);
    expect(upstream).toBe(1);
    for (const path of paths) await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });

    const disabledOwner = await login(disabled.url);
    const off = new URL(`/api/transcribe?workspaceId=${disabledOwner.workspace.id}`, disabled.url);
    const disabledHeaders = { cookie: disabledOwner.cookie, "content-type": "audio/wav" };
    expect(await (await fetch(off, { headers: disabledHeaders })).json()).toEqual({
      transcriptionEnabled: false,
    });
    const unavailable = await fetch(off, {
      method: "POST",
      headers: disabledHeaders,
      body: "mock source",
    });
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ error: "transcription_unavailable" });
  } finally {
    await app.close();
    await disabled.close();
  }
});
