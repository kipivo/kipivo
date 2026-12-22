import { desktopErrorKey, useTranslations } from "@kipivo/i18n/desktop";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { connectTerminal } from "../../lib/terminal.js";
import "@xterm/xterm/css/xterm.css";

function colors() {
  const style = getComputedStyle(document.documentElement);
  const color = (token: string) => style.getPropertyValue("--color-" + token).trim();
  return {
    foreground: color("ink"),
    background: color("canvas"),
    cursor: color("accent"),
    cursorAccent: color("canvas"),
    selectionBackground: "#db663a50",
  };
}

type Status = "terminal.exited" | ReturnType<typeof desktopErrorKey>;

export default function TerminalPane({ active, expanded }: { active: boolean; expanded: boolean }) {
  const t = useTranslations("app");
  const container = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const host = container.current!;
    const term = new Terminal({
      theme: colors(),
      minimumContrastRatio: 4.5,
      fontFamily: 'Menlo, Consolas, "Liberation Mono", monospace',
      fontSize: 13,
      lineHeight: 1.2,
      scrollback: 3000,
      logLevel: "off",
    });
    const sizing = new FitAddon();
    term.loadAddon(sizing);
    // Shell output cannot request links or clipboard access in this WebView.
    term.parser.registerOscHandler(8, () => true);
    term.parser.registerOscHandler(52, () => true);
    term.open(host);
    terminal.current = term;
    function fit() {
      if (!host.clientWidth || !host.clientHeight) return;
      const size = sizing.proposeDimensions();
      if (size) term.resize(Math.min(1000, size.cols), Math.min(500, size.rows));
    }
    fit();
    const session = connectTerminal(
      { cols: term.cols, rows: term.rows },
      {
        render: (bytes) => new Promise<void>((resolve) => term.write(bytes, resolve)),
        ended(reason) {
          term.options.disableStdin = true;
          setStatus(
            reason === undefined
              ? "terminal.exited"
              : desktopErrorKey(reason, "TERMINAL_UNAVAILABLE"),
          );
        },
      },
    );
    term.onData(session.write);
    term.onBinary(session.binary);
    term.onResize(session.resize);
    const resize = new ResizeObserver(fit);
    resize.observe(host);
    const syncTheme = () => {
      term.options.theme = colors();
    };
    const theme = new MutationObserver(syncTheme);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    scheme.addEventListener("change", syncTheme);
    return () => {
      resize.disconnect();
      theme.disconnect();
      scheme.removeEventListener("change", syncTheme);
      session.dispose();
      terminal.current = null;
      term.dispose();
    };
  }, [attempt]);

  useEffect(() => {
    terminal.current?.textarea?.setAttribute("aria-label", t("terminal.input"));
  }, [attempt, t]);

  useEffect(() => {
    if (active) terminal.current?.focus();
  }, [attempt, active, expanded]);

  return (
    <div className="flex min-h-0 flex-1 flex-col pt-0.75 pr-2 pb-2 pl-4.5" hidden={!active}>
      <div className="min-h-0 flex-1 overflow-hidden" ref={container} />
      {status && (
        <div className="flex items-center justify-between gap-0.75 border-t border-line text-xs text-secondary">
          <span role="status">{t(status)}</span>
          <button
            className="tool text-accent"
            onClick={() => {
              setStatus(null);
              setAttempt(attempt + 1);
            }}
          >
            <RotateCw />
            {t("terminal.restart")}
          </button>
        </div>
      )}
    </div>
  );
}
