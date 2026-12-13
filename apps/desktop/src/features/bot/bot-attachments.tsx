import { useTranslations } from "@kipivo/i18n/desktop";
import type { BotAttachment } from "@kipivo/protocol/domain";
import { Button } from "@kipivo/ui/web";
import { useRef } from "react";
import { readAttachment } from "../../lib/bot-attachments";

export function BotAttachments({
  items,
  set,
  busy,
  perform,
}: {
  items: BotAttachment[];
  set: (files: BotAttachment[]) => void;
  busy: boolean;
  perform: (action: () => Promise<void>) => Promise<void>;
}) {
  const t = useTranslations();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-2">
      <input
        ref={input}
        className="hidden"
        type="file"
        multiple
        accept=".pdf,.docx,.pptx,.xlsx,.md,.txt,.csv,.json,image/png,image/jpeg,image/webp"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          void perform(async () => {
            try {
              if (items.length + files.length > 3) throw new Error();
              set([...items, ...(await Promise.all(files.map(readAttachment)))]);
            } catch {
              throw new Error("BOT_ATTACHMENT");
            }
          });
        }}
      />
      <Button
        size="sm"
        variant="secondary"
        disabled={busy || items.length >= 3}
        onClick={() => input.current?.click()}
      >
        {t("studio.attach")}
      </Button>
      {!!items.length && <p className="text-xs text-muted-foreground">{t("studio.fileHint")}</p>}
      {items.map((item, i) => (
        <div key={i} className="flex items-start gap-2">
          <details className="min-w-0 flex-1 break-all text-xs">
            <summary className="cursor-pointer">
              {item.name} · {item.kind === "image" ? "JPEG" : item.text.length + "/24000"}
            </summary>
            {item.kind === "image" ? (
              <img
                alt={item.name}
                className="max-h-48"
                src={"data:image/jpeg;base64," + item.data}
              />
            ) : (
              <pre className="max-h-44 overflow-auto whitespace-pre-wrap">{item.text}</pre>
            )}
          </details>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => set(items.filter((_, index) => index !== i))}
          >
            {t("studio.remove")}
          </Button>
        </div>
      ))}
    </div>
  );
}
