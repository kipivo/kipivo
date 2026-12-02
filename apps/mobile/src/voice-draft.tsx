import * as m from "@kipivo/i18n/messages";
import { useLocale } from "@kipivo/i18n";
import { keys } from "@kipivo/client/react";
import { maxVoiceBytes, maxVoiceDurationMs } from "@kipivo/protocol";
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from "expo-audio";
import { File } from "expo-file-system";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { AppState, Pressable, StyleSheet, View, type GestureResponderEvent } from "react-native";
import { useSession } from "./session";
import { useTheme } from "./theme";
import { Body } from "./ui";

const voiceMessages = {
  permission: m.voicePermission,
  failed: m.voiceFailed,
  draft: m.voiceDraft,
};
type VoiceMessage = keyof typeof voiceMessages;

export function VoiceDraft(props: {
  disabled?: boolean;
  onText: (text: string) => void;
  onBusy?: (value: boolean) => void;
}) {
  const { client, workspaceId } = useSession();
  const enabled = useQuery({
    queryKey: [...keys.workspace(workspaceId), "transcription-capability"],
    queryFn: ({ signal }) => client.voice.available(workspaceId, signal),
  });
  return enabled.data === true ? <VoiceRecorder {...props} /> : null;
}

type Phase = "idle" | "starting" | "recording" | "transcribing";
type Recording = {
  origin?: number;
  uri?: string;
  released: boolean;
  canceled: boolean;
  recording: boolean;
};

function VoiceRecorder({
  disabled,
  onText,
  onBusy,
}: {
  disabled?: boolean;
  onText: (text: string) => void;
  onBusy?: (value: boolean) => void;
}) {
  const { client, workspaceId } = useSession();
  const { t } = useLocale();
  const theme = useTheme();
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const status = useAudioRecorderState(recorder, 150);
  const operation = useRef<AbortController | null>(null);
  const gesture = useRef<Recording | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const active = useRef(true);
  const [phase, setPhase] = useState<Phase>("idle");
  const [canceling, setCanceling] = useState(false);
  const [message, setMessage] = useState<VoiceMessage>();

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      operation.current?.abort();
      if (timer.current) clearTimeout(timer.current);
      if (gesture.current) {
        const entry = gesture.current;
        entry.canceled = true;
        entry.released = true;
        if (entry.recording) void finish(entry);
      }
      onBusy?.(false);
    };
  }, [onBusy]);

  async function finish(entry: Recording) {
    if (gesture.current !== entry) return;
    gesture.current = null;
    if (timer.current) clearTimeout(timer.current);
    const abort = new AbortController();
    operation.current = abort;
    let file: File | undefined;
    try {
      const uri = entry.uri ?? recorder.uri;
      if (uri) file = new File(uri);
      await recorder.stop();
      if (!file && recorder.uri) file = new File(recorder.uri);
      if (!active.current || entry.canceled) return;
      if (!file || !file.size || file.size > maxVoiceBytes) throw new Error("Invalid recording");
      setPhase("transcribing");
      const { text } = await client.voice.transcribe(workspaceId, "audio/mp4", file, abort.signal);
      if (active.current && !abort.signal.aborted && text.trim()) {
        onText(text.trim());
        setMessage("draft");
      }
    } catch {
      if (active.current && !entry.canceled && !abort.signal.aborted) setMessage("failed");
    } finally {
      try {
        if (file?.exists) file.delete();
      } catch {
        /* cache cleanup can also occur on eviction */
      }
      if (operation.current === abort) operation.current = null;
      await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
      if (active.current) {
        setPhase("idle");
        onBusy?.(false);
      }
    }
  }

  async function start(origin?: number) {
    if (disabled || phase !== "idle" || gesture.current || AppState.currentState !== "active")
      return;
    const entry: Recording = {
      origin,
      released: false,
      canceled: false,
      recording: false,
    };
    gesture.current = entry;
    setMessage(undefined);
    setCanceling(false);
    setPhase("starting");
    onBusy?.(true);
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        if (active.current) setMessage("permission");
        return;
      }
      if (!active.current || entry.released) return;
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      entry.uri = recorder.uri ?? undefined;
      if (!active.current || entry.released) {
        entry.canceled = true;
        await finish(entry);
        return;
      }
      recorder.record();
      entry.recording = true;
      setPhase("recording");
      timer.current = setTimeout(() => void finish(entry), maxVoiceDurationMs - 750);
    } catch {
      if (active.current) setMessage("failed");
    } finally {
      if (gesture.current === entry && !entry.recording) {
        gesture.current = null;
        await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
        if (active.current) {
          setPhase("idle");
          onBusy?.(false);
        }
      }
    }
  }

  function release() {
    const entry = gesture.current;
    if (!entry) return;
    entry.released = true;
    if (entry.recording) void finish(entry);
  }

  function move(event: GestureResponderEvent) {
    const entry = gesture.current;
    if (!entry || entry.origin === undefined) return;
    entry.canceled = entry.origin - event.nativeEvent.pageX >= 64;
    setCanceling(entry.canceled);
  }

  useEffect(() => {
    if (phase !== "recording" && phase !== "starting") return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") return;
      const entry = gesture.current;
      if (!entry) return;
      entry.canceled = true;
      entry.released = true;
      if (entry.recording) void finish(entry);
    });
    return () => subscription.remove();
  }, [phase, workspaceId]);

  const held = phase === "recording" || phase === "starting";
  const label =
    phase === "recording"
      ? t(m.voiceRecording, { seconds: Math.floor(status.durationMillis / 1_000) })
      : phase === "transcribing"
        ? t(m.voiceTranscribing)
        : t(m.voiceHold);
  return (
    <View style={styles.container}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={held ? t(m.voiceTapStop) : t(m.voiceHold)}
        accessibilityActions={[
          {
            name: "activate",
            label: held ? t(m.voiceTapStop) : t(m.voiceHold),
          },
        ]}
        accessibilityState={{ busy: phase === "transcribing", disabled: !!disabled }}
        onAccessibilityAction={() => (held ? release() : void start())}
        disabled={disabled || phase === "transcribing"}
        pressRetentionOffset={{ left: 96, top: 32, right: 24, bottom: 32 }}
        onPressIn={(event) => void start(event.nativeEvent.pageX)}
        onPressOut={release}
        onTouchMove={move}
        onTouchCancel={() => {
          if (gesture.current) gesture.current.canceled = true;
          release();
        }}
        style={[styles.button, { borderColor: theme.line }]}
      >
        <Body>{label}</Body>
      </Pressable>
      {held && <Body tone="muted">{t(canceling ? m.voiceReleaseCancel : m.voiceSlide)}</Body>}
      {message && (
        <Body tone={message === "draft" ? "muted" : "danger"}>{t(voiceMessages[message])}</Body>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 6, alignItems: "flex-start" },
  button: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
  },
});
