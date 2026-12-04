import { maxVoiceDurationMs, type voiceMime } from "@kipivo/protocol";
import type { z } from "zod";

type VoiceMime = z.infer<typeof voiceMime>;
const sampleRate = 16_000;
const maxDecodedBytes = (maxVoiceDurationMs * sampleRate * 2) / 1_000;
const formats: Record<VoiceMime, string> = {
  "audio/m4a": "mov",
  "audio/mp4": "mov",
  "audio/webm": "matroska",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
};

export type AudioDecoder = (
  path: string,
  mime: VoiceMime,
  signal: AbortSignal,
) => Promise<{ wav: Uint8Array<ArrayBuffer>; durationMs: number } | undefined>;

export function encodeVoiceWav(pcm: Uint8Array) {
  if (!pcm.length || pcm.length > maxDecodedBytes || pcm.length % 2) return;
  const output = new Uint8Array(44 + pcm.length);
  const view = new DataView(output.buffer);
  for (const [offset, label] of [
    [0, "RIFF"],
    [8, "WAVEfmt "],
    [36, "data"],
  ] as const)
    output.set(new TextEncoder().encode(label), offset);
  view.setUint32(4, output.length - 8, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(40, pcm.length, true);
  output.set(pcm, 44);
  return { wav: output, durationMs: Math.ceil((pcm.length * 1_000) / (sampleRate * 2)) };
}

export function ffmpegAudioDecoder(program = Bun.which("ffmpeg")): AudioDecoder | undefined {
  if (!program) return;
  return async (path, mime, requestSignal) => {
    const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(15_000)]);
    const subprocess = Bun.spawn(
      [
        program,
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-threads",
        "1",
        "-max_alloc",
        "33554432",
        "-protocol_whitelist",
        "file,pipe",
        "-f",
        formats[mime],
        "-i",
        path,
        "-map",
        "0:a:0",
        "-vn",
        "-sn",
        "-dn",
        "-threads",
        "1",
        "-ac",
        "1",
        "-ar",
        String(sampleRate),
        "-af",
        "aresample=async=1:first_pts=0",
        "-t",
        String(maxVoiceDurationMs / 1_000 + 1),
        "-f",
        "s16le",
        "pipe:1",
      ],
      { stdin: "ignore", stderr: "ignore", stdout: "pipe", signal, env: {} },
    );
    try {
      const bytes = new Uint8Array(await new Response(subprocess.stdout).arrayBuffer());
      if ((await subprocess.exited) !== 0) return;
      return encodeVoiceWav(bytes);
    } finally {
      subprocess.kill();
      await subprocess.exited;
    }
  };
}
