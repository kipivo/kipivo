import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { useEffect, useState } from "react";

export function RunElapsed({ start, end }: { start: string; end: string | null }) {
  const { t } = useLocale();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (end) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [start, end]);
  const seconds = Math.max(
    0,
    Math.floor(((end ? Date.parse(end) : now) - Date.parse(start)) / 1000),
  );
  const elapsed = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60];
  return (
    <time
      aria-label={`${t(m.timelineElapsed)} ${elapsed.join(":")}`}
      dateTime={`PT${seconds}S`}
      className="font-mono text-xs tabular-nums text-muted-foreground"
    >
      {elapsed.map((part) => String(part).padStart(2, "0")).join(":")}
    </time>
  );
}
