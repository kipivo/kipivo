import { useTranslations } from "@kipivo/i18n/web";
import { Badge, Button, Panel } from "@kipivo/ui/web";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

export const Route = createFileRoute("/download")({
  component: DownloadPage,
});

function DownloadPage() {
  const t = useTranslations();
  const deliverables = [
    {
      id: "desktop-macos",
      title: t("download.mac"),
      badge: t("download.runtime"),
      description: t("download.macText"),
      command: "brew install --cask kipivo\n# Or build from source:\npnpm --filter desktop build",
    },
    {
      id: "desktop-windows",
      title: t("download.windows"),
      badge: t("download.pipe"),
      description: t("download.windowsText"),
      command: "winget install Kipivo.Desktop",
    },
    {
      id: "host-runtime",
      title: t("download.host"),
      badge: t("download.concurrent"),
      description: t("download.hostText"),
      command: "curl -fsSL https://kipivo.com/install.sh | sh && kipivo daemon install",
    },
    {
      id: "mobile",
      title: t("download.mobile"),
      badge: t("download.push"),
      description: t("download.mobileText"),
      command: "kipivo host pair   # Scan the generated kipivo://pair?... QR from Kipivo Mobile",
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
            <div className="relative rounded-md border border-border bg-muted/40 p-3 pr-20">
              <pre className="whitespace-pre-wrap break-all font-mono text-xs leading-relaxed text-foreground">
                {item.command}
              </pre>
              <Button
                size="sm"
                variant="secondary"
                className="absolute top-2 right-2"
                onClick={() => handleCopy(item.id, item.command)}
              >
                {copiedId === item.id ? t("download.copied") : t("download.copy")}
              </Button>
            </div>
          </Panel>
        ))}
      </div>
    </div>
  );
}
