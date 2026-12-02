import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { quietHours } from "@kipivo/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { z } from "zod";
import { useSession } from "../../session";
import { Action, Body, Field, LoadError, Pending, Screen, Section } from "../../ui";

const queryKey = ["notification-quiet-hours"];
type Quiet = z.infer<typeof quietHours>;

export default function QuietHours() {
  const { client } = useSession();
  const hours = useQuery({
    queryKey,
    queryFn: ({ signal }) => client.rpc.notifications.quietHours({}, { signal }),
  });
  if (hours.isPending)
    return (
      <Screen>
        <Pending />
      </Screen>
    );
  if (hours.isError)
    return (
      <Screen>
        <LoadError retry={hours.refetch} />
      </Screen>
    );
  return <Editor key={JSON.stringify(hours.data)} hours={hours.data} />;
}

function Editor({ hours }: { hours: Quiet | null }) {
  const { client } = useSession();
  const { t } = useLocale();
  const cache = useQueryClient();
  const [start, setStart] = useState(hours?.start ?? "22:00");
  const [end, setEnd] = useState(hours?.end ?? "07:00");
  const [timezone, setTimezone] = useState(
    hours?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC",
  );
  const [invalid, setInvalid] = useState(false);
  const save = useMutation({
    mutationFn: (hours: Quiet | null) => client.rpc.notifications.saveQuietHours({ hours }),
    onSuccess: (saved) => cache.setQueryData(queryKey, saved),
  });
  function submit() {
    const result = quietHours.safeParse({
      start: start.trim(),
      end: end.trim(),
      timezone: timezone.trim(),
    });
    setInvalid(!result.success);
    if (result.success) save.mutate(result.data);
  }
  return (
    <Screen>
      <Section title={t(m.inboxQuiet)}>
        <Body tone="muted">{t(m.inboxQuietHint)}</Body>
        <Field label={t(m.inboxQuietStart)} value={start} onChangeText={setStart} maxLength={5} />
        <Field label={t(m.inboxQuietEnd)} value={end} onChangeText={setEnd} maxLength={5} />
        <Field
          label={t(m.inboxQuietTimezone)}
          value={timezone}
          onChangeText={setTimezone}
          autoCapitalize="none"
          autoCorrect={false}
        />
        {invalid && <Body tone="danger">{t(m.inboxQuietInvalid)}</Body>}
        {save.isError && <Body tone="danger">{t(m.settingsFailed)}</Body>}
        <Action label={t(m.botSettingsSave)} onPress={submit} disabled={save.isPending} />
        {hours && (
          <Action
            label={t(m.inboxQuietOff)}
            kind="secondary"
            onPress={() => save.mutate(null)}
            disabled={save.isPending}
          />
        )}
      </Section>
    </Screen>
  );
}
