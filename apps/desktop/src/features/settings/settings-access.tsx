import { Globe2, ShieldCheck } from "lucide-react";
import { useState } from "react";
import type { Workspace } from "../../app/controller.js";

export function Access({ app }: { app: Workspace }) {
  const { state: s, t, busy } = app;
  const [domain, setDomain] = useState("");
  const cli =
    s.active.source === "codex" ? t.codexAccess : s.active.source === "pi" ? t.piAccess : undefined;

  return (
    <div className="stack access">
      <div className="access-row">
        <ShieldCheck />
        <div>
          <strong>{t.allowWrites}</strong>
          <p>{cli ?? (s.allowWrite ? t.writeDetails : t.readDetails)}</p>
        </div>
        <button
          className="toggle"
          aria-label={t.allowWrites}
          role="switch"
          aria-checked={s.allowWrite}
          disabled={busy}
          onClick={() => void app.grant("write", !s.allowWrite)}
        >
          <span />
        </button>
      </div>
      {!cli && (
        <>
          <div className="access-row">
            <Globe2 />
            <div>
              <strong>{s.browserHost || t.browserOff}</strong>
              <p>{s.browserHost ? t.browserHintOn : t.browserHint}</p>
            </div>
            {s.browserHost && (
              <button
                className="secondary"
                disabled={busy}
                onClick={() => void app.grant("browser", false)}
              >
                {t.revoke}
              </button>
            )}
          </div>
          {!s.browserHost && (
            <form
              className="domain"
              onSubmit={(e) => {
                e.preventDefault();
                void app.grant("browser", true, domain);
              }}
            >
              <input
                aria-label={t.domain}
                autoCapitalize="off"
                spellCheck={false}
                placeholder="docs.example.com"
                value={domain}
                maxLength={253}
                required
                onChange={(e) => setDomain(e.target.value)}
              />
              <button type="submit" className="primary" disabled={busy || !domain.trim()}>
                {t.grant}
              </button>
            </form>
          )}
        </>
      )}
      <p className="footnote">{t.accessNote}</p>
    </div>
  );
}
