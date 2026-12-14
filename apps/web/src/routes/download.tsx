import { useTranslations } from "@kipivo/i18n/web";
import { Alert, Badge, Button, Panel } from "@kipivo/ui/web";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

export const Route = createFileRoute("/download")({
  component: DownloadPage,
});

const QUICK_INSTALL_COMMAND = "curl -fsSL https://kipivo.com/install.sh | sh";

type VisitorOs = "macos" | "windows" | "linux" | null;

function detectVisitorOs(): VisitorOs {
  if (typeof navigator === "undefined") return null;
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("mac os") || ua.includes("macintosh")) return "macos";
  if (ua.includes("windows")) return "windows";
  if (ua.includes("linux")) return "linux";
  return null;
}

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

  const [visitorOs, setVisitorOs] = useState<VisitorOs>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyErrorId, setCopyErrorId] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setVisitorOs(detectVisitorOs());
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const deliverables = [
    {
      id: "desktop-macos",
      os: "macos" as const,
      title: t("download.mac"),
      badge: t("download.runtime"),
      tone: "info" as const,
      description: t("download.macText"),
      command:
        "pnpm install --frozen-lockfile\npnpm --filter desktop build:bundle --debug --no-sign",
    },
    {
      id: "desktop-windows",
      os: "windows" as const,
      title: t("download.windows"),
      badge: t("download.pipe"),
      tone: "neutral" as const,
      description: t("download.windowsText"),
      command: null,
    },
    {
      id: "host-runtime",
      os: "linux" as const,
      title: t("download.host"),
      badge: t("download.concurrent"),
      tone: "neutral" as const,
      description: t("download.hostText"),
      command: "node tools/hosting/bot-host.mjs doctor --login --linger",
    },
    {
      id: "mobile",
      os: null,
      title: t("download.mobile"),
      badge: t("download.push"),
      tone: "neutral" as const,
      description: t("download.mobileText"),
      command: null,
    },
  ] as const;

  async function handleCopy(id: string, command: string) {
    setCopyErrorId(null);
    if (!navigator.clipboard?.writeText) {
      setCopyErrorId(id);
      return;
    }
    try {
      await navigator.clipboard.writeText(command);
      setCopiedId(id);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setCopiedId((current) => (current === id ? null : current));
      }, 2000);
    } catch {
      setCopyErrorId(id);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground">{t("download.title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("download.text")}</p>
      </div>

      <Panel
        className="border-ring/35"
        title={t("download.quickTitle")}
        description={t("download.quickText")}
        actions={
          visitorOs === "macos" || visitorOs === "linux" ? (
            <Badge tone="info">{t("download.recommended")}</Badge>
          ) : null
        }
      >
        <div className="space-y-3">
          <div className="relative rounded-control border border-border bg-sidebar p-3.5 pr-24">
            <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground">
              {QUICK_INSTALL_COMMAND}
            </pre>
            <Button
              size="sm"
              variant={copiedId === "quick" ? "primary" : "secondary"}
              className="absolute top-2.5 right-2.5"
              onClick={() => void handleCopy("quick", QUICK_INSTALL_COMMAND)}
            >
              {copiedId === "quick" ? t("download.copied") : t("download.copy")}
            </Button>
          </div>
          {copyErrorId === "quick" && (
            <Alert tone="error" className="text-xs">
              {t("download.copyError")}
            </Alert>
          )}
          <p className="text-xs text-muted-foreground">{t("download.prereqs")}</p>
        </div>
      </Panel>

      <div className="grid gap-4 md:grid-cols-2">
        {deliverables.map((item) => {
          const highlighted = visitorOs !== null && item.os === visitorOs;
          return (
            <Panel
              key={item.id}
              className={highlighted ? "border-ring/35" : undefined}
              title={
                <span className="inline-flex flex-wrap items-center gap-2">
                  <span>{item.title}</span>
                  {highlighted && (
                    <Badge tone="success" size="sm">
                      {t("download.recommended")}
                    </Badge>
                  )}
                </span>
              }
              description={item.description}
              actions={<Badge tone={item.tone}>{item.badge}</Badge>}
            >
              {item.id === "desktop-macos" &&
                releases.map((r) => (
                  <section
                    className="mb-4 space-y-1.5 rounded-control border border-border bg-accent/40 p-3"
                    key={r.file}
                  >
                    <a
                      href={"/releases/" + r.file}
                      download
                      className="font-semibold text-accent-foreground underline-offset-4 hover:underline"
                    >
                      {t("site.download")} · {r.file}
                    </a>
                    <code className="block break-all font-mono text-[11px] text-muted-foreground">
                      SHA-256 {r.sha256}
                    </code>
                  </section>
                ))}
              {item.command ? (
                <div className="space-y-2">
                  <div className="relative rounded-control border border-border bg-sidebar p-3.5 pr-24">
                    <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground">
                      {item.command}
                    </pre>
                    <Button
                      size="sm"
                      variant={copiedId === item.id ? "primary" : "secondary"}
                      className="absolute top-2.5 right-2.5"
                      onClick={() => item.command && void handleCopy(item.id, item.command)}
                    >
                      {copiedId === item.id ? t("download.copied") : t("download.copy")}
                    </Button>
                  </div>
                  {copyErrorId === item.id && (
                    <Alert tone="error" className="text-xs">
                      {t("download.copyError")}
                    </Alert>
                  )}
                </div>
              ) : (
                <p className="rounded-control border border-dashed border-border px-3 py-2.5 text-sm text-muted-foreground">
                  {t("download.pending")}
                </p>
              )}
            </Panel>
          );
        })}
      </div>
    </div>
  );
}
