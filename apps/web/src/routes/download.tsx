import { useTranslations } from "@kipivo/i18n/web";
import { Badge, Button, Panel } from "@kipivo/ui/web";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

export const Route = createFileRoute("/download")({
  component: DownloadPage,
});

function DownloadPage() {
  const t = useTranslations();
  const releases = Object.entries(
    import.meta.glob<{ default: { file: string; sha256: string } }>("../releases/*.json", {
      eager: true,
    }),
  )
    .map(([, m]) => m.default)
    .filter(
      (r) =>
        /^Kipivo-[0-9a-f]{12,40}-(arm64|x86_64)\.zip$/.test(r.file) &&
        /^[0-9a-f]{64}$/.test(r.sha256),
    );
  const deliverables = [
    {
      id: "desktop-macos",
      title: t("download.mac"),
      badge: t("download.runtime"),
      description: t("download.macText"),
      command:
        "pnpm install --frozen-lockfile\npnpm --filter desktop build:bundle --debug --no-sign",
    },
    {
      id: "desktop-windows",
      title: t("download.windows"),
      badge: t("download.pipe"),
      description: t("download.windowsText"),
      command: null,
    },
    {
      id: "host-runtime",
      title: t("download.host"),
      badge: t("download.concurrent"),
      description: t("download.hostText"),
      command: "node tools/hosting/bot-host.mjs doctor --login --linger",
    },
    {
      id: "mobile",
      title: t("download.mobile"),
      badge: t("download.push"),
      description: t("download.mobileText"),
      command: null,
    },
  ] as const;

  const [copiedId, setCopiedId] = useState<string | null>(null);

  function handleCopy(id: string, command: string) {
    void navigator.clipboard?.writeText(command).then(() => {
      setCopiedId(id);
      setTimeout(() => {
        setCopiedId((current) => (current === id ? null : current));
      }, 2000);
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground">{t("download.title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("download.text")}</p>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {deliverables.map((item) => (
          <Panel
            key={item.id}
            title={item.title}
            description={item.description}
            actions={<Badge tone="info">{item.badge}</Badge>}
          >
            {item.id === "desktop-macos" &&
              releases.map((r) => (
                <section className="space-y-2 pb-4" key={r.file}>
                  <a href={"/releases/" + r.file} download className="font-semibold underline">
                    {t("site.download")} · {r.file}
                  </a>
                  <code className="block break-all text-xs text-muted-foreground">
                    SHA-256 {r.sha256}
                  </code>
                </section>
              ))}
            {item.command ? (
              <div className="relative rounded-md border border-border bg-muted/40 p-3 pr-20">
                <pre className="whitespace-pre-wrap break-all font-mono text-xs leading-relaxed text-foreground">
                  {item.command}
                </pre>
                <Button
                  size="sm"
                  variant="secondary"
                  className="absolute top-2 right-2"
                  onClick={() => item.command && handleCopy(item.id, item.command)}
                >
                  {copiedId === item.id ? t("download.copied") : t("download.copy")}
                </Button>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{t("download.pending")}</p>
            )}
          </Panel>
        ))}
      </div>
    </div>
  );
}
