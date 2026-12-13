import { verifyMobilePairing, type MobileTicket } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useRef, useState } from "react";
import { allowedEndpoint, allowLocal } from "../../lib/auth-endpoint";

export function MobilePairing({
  apiBaseUrl,
  accessToken,
}: {
  apiBaseUrl: string;
  accessToken?: string;
}) {
  const t = useTranslations();
  const [ticket, setTicket] = useState<MobileTicket>();
  const [pending, setPending] = useState(false);
  const [sas, setSas] = useState<string>();
  const [notice, setNotice] = useState<"pairError" | "copied" | "copyError" | "pairExpired">();
  const session = useRef<AbortController | undefined>(undefined);
  const available = !!accessToken && !!apiBaseUrl && allowedEndpoint(apiBaseUrl, allowLocal);
  useEffect(() => {
    setTicket(undefined);
    setSas(undefined);
    setNotice(undefined);
    setPending(false);
    return () => session.current?.abort();
  }, [apiBaseUrl, accessToken]);
  async function start() {
    if (!available || !accessToken) return;
    session.current?.abort();
    const controller = new AbortController();
    session.current = controller;
    const { signal } = controller;
    setTicket(undefined);
    setSas(undefined);
    setNotice(undefined);
    setPending(true);
    try {
      const code = await verifyMobilePairing({
        apiBaseUrl,
        accessToken,
        signal,
        onTicket: (next) => {
          if (!signal.aborted) {
            setTicket(next);
            setPending(false);
          }
        },
      });
      if (!signal.aborted) {
        setSas(code);
        setNotice(undefined);
      }
    } catch (err) {
      if (!signal.aborted)
        setNotice(
          err instanceof DOMException && err.name === "TimeoutError" ? "pairExpired" : "pairError",
        );
    } finally {
      if (!signal.aborted) {
        setPending(false);
        setTicket(undefined);
      }
    }
  }
  async function copy(current: MobileTicket) {
    const signal = session.current?.signal;
    if (!signal || signal.aborted || Date.now() >= Date.parse(current.expiresAt)) return;
    try {
      await navigator.clipboard.writeText(current.uri);
      if (!signal.aborted) setNotice("copied");
    } catch {
      if (!signal.aborted) setNotice("copyError");
    }
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {t(available ? "settings.scan" : "settings.pairLogin")}
      </p>
      {ticket && (
        <div className="space-y-3">
          <QRCodeSVG
            size={320}
            marginSize={4}
            value={ticket.uri}
            level="M"
            className="h-auto max-w-full"
            role="img"
            title={t("settings.qr")}
          />
          <p>{t("settings.expires", { time: new Date(ticket.expiresAt) })}</p>
          <Button size="sm" variant="secondary" onClick={() => void copy(ticket)}>
            {t("settings.copy")}
          </Button>
        </div>
      )}
      {sas && (
        <div role="status">
          <p>{t("settings.pairCompare")}</p>
          <strong className="font-mono text-lg tracking-wide break-words">{sas}</strong>
        </div>
      )}
      <Button size="sm" disabled={!available} loading={pending} onClick={() => void start()}>
        {t(ticket || sas ? "settings.rotate" : "settings.createPair")}
      </Button>
      {notice && <p role={notice === "copied" ? "status" : "alert"}>{t(`settings.${notice}`)}</p>}
    </div>
  );
}
