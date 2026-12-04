import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button, Input } from "@kipivo/ui";
import { useRef, useState, type FormEvent } from "react";
import { useAction } from "@kipivo/diff/shared";
import { useConsole } from "@kipivo/blocks";
import { SettingsError, SettingsField } from "@kipivo/blocks/chat-support";

export function SkillImport({
  workspaceId,
  onImported,
}: {
  workspaceId: string;
  onImported: () => void;
}) {
  const { client } = useConsole();
  const { t } = useLocale();
  const disclosure = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);
  const [imported, setImported] = useState(false);
  const action = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const source = String(new FormData(form).get("source") ?? "").trim();
    if (!source) return;
    setImported(false);
    void action.perform(async () => {
      await client.rpc.skills.import({ workspaceId, source });
      form.reset();
      if (disclosure.current?.open) {
        disclosure.current.open = false;
        summary.current?.focus();
      }
      setImported(true);
      onImported();
    });
  }
  return (
    <div className="grid gap-2">
      <details ref={disclosure} className="rounded-control border border-border bg-muted/35">
        <summary
          ref={summary}
          className="cursor-pointer rounded-control px-3 py-2 text-sm font-semibold focus-visible:outline focus-visible:outline-primary"
        >
          {t(m.skillImportTitle)}
        </summary>
        <form onSubmit={submit} className="border-t border-border p-3">
          <fieldset disabled={action.pending} className="grid min-w-0 gap-3">
            <p className="text-sm text-muted-foreground">{t(m.skillImportHint)}</p>
            <SettingsField label="skill.importSource">
              {(props) => (
                <Input
                  {...props}
                  name="source"
                  required
                  maxLength={2000}
                  autoComplete="off"
                  spellCheck={false}
                />
              )}
            </SettingsField>
            <SettingsError error={action.error} />
            <Button type="submit" className="justify-self-end">
              {t(action.pending ? m.skillImportPending : m.skillImportAction)}
            </Button>
          </fieldset>
        </form>
      </details>
      <div role="status" className={imported ? "text-sm text-success" : "sr-only"}>
        {imported ? t(m.skillImportSuccess) : ""}
      </div>
    </div>
  );
}
