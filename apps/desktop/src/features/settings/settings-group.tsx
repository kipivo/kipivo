import { Info, Star } from "lucide-react";
import type { ReactNode } from "react";
import type { Workspace } from "../../app/controller.js";
import type { Theme } from "../../i18n/index.js";

export interface SearchableSettingsItem {
  label: string;
  group: string;
  keywords: readonly string[];
}

export function filterDesktopSettingsItems<T extends SearchableSettingsItem>(
  items: readonly T[],
  rawQuery: string,
): readonly T[] {
  const term = rawQuery.trim().toLowerCase();
  if (!term) return items;
  return items.filter(
    (item) =>
      item.label.toLowerCase().includes(term) ||
      item.group.toLowerCase().includes(term) ||
      item.keywords.some((kw) => kw.toLowerCase().includes(term)),
  );
}

export function SettingsGroup({
  setting,
  title,
  action,
  children,
}: {
  title?: ReactNode;
  setting?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="settings-group" data-setting={setting}>
      {(title || action) && (
        <div className="settings-group-head">
          {title && <h3>{title}</h3>}
          {action}
        </div>
      )}
      <div className="settings-card">{children}</div>
    </section>
  );
}

export function SettingsRow({
  setting,
  label,
  htmlFor,
  description,
  children,
  className,
}: {
  label: ReactNode;
  setting?: string;
  htmlFor?: string;
  description?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-setting={setting}
      className={className ? `settings-row ${className}` : "settings-row"}
    >
      <div className="settings-row-meta">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="settings-row-label">
            {label}
          </label>
        ) : (
          <strong>{label}</strong>
        )}
        {description && <p>{description}</p>}
      </div>
      {children !== undefined && <div className="settings-row-control">{children}</div>}
    </div>
  );
}

export function DefaultSourceButton({ app, sourceId }: { app: Workspace; sourceId: string }) {
  const { state, t, busy } = app;
  const isDefault = state.settings.defaultSource === sourceId;
  return (
    <button
      type="button"
      className="icon star-btn"
      aria-label={t.setDefault}
      title={isDefault ? t.defaultBadge : t.setDefault}
      aria-pressed={isDefault}
      disabled={busy}
      onClick={() => {
        const nextDefault = isDefault ? "" : sourceId;
        void app.saveSettings({ ...state.settings, defaultSource: nextDefault });
      }}
    >
      <Star />
    </button>
  );
}

export function InfoTip({ text }: { text: string }) {
  return (
    <span className="info-tip" tabIndex={0} role="note" aria-label={text} data-tip={text}>
      <Info />
    </span>
  );
}

export function ThemeThumb({ kind }: { kind: Theme }) {
  if (kind === "light") {
    return (
      <svg className="theme-thumb" viewBox="0 0 42 26" fill="none" aria-hidden="true">
        <rect x="0.5" y="0.5" width="41" height="25" rx="4.5" fill="#FAF9F7" stroke="#D6D3CD" />
        <rect x="1" y="1" width="11" height="24" rx="4" fill="#F1F0ED" />
        <rect x="15" y="5" width="18" height="2.5" rx="1.25" fill="#232220" fillOpacity="0.65" />
        <rect x="15" y="10.5" width="22" height="5" rx="2" fill="#FFFFFF" stroke="#E5E2DC" />
        <rect x="15" y="18" width="14" height="3.5" rx="1.75" fill="#232220" />
      </svg>
    );
  }
  if (kind === "dark") {
    return (
      <svg className="theme-thumb" viewBox="0 0 42 26" fill="none" aria-hidden="true">
        <rect x="0.5" y="0.5" width="41" height="25" rx="4.5" fill="#252523" stroke="#474540" />
        <rect x="1" y="1" width="11" height="24" rx="4" fill="#161614" />
        <rect x="15" y="5" width="18" height="2.5" rx="1.25" fill="#F4F2EF" fillOpacity="0.72" />
        <rect x="15" y="10.5" width="22" height="5" rx="2" fill="#1C1C1A" stroke="#3A3935" />
        <rect x="15" y="18" width="14" height="3.5" rx="1.75" fill="#F4F2EF" />
      </svg>
    );
  }
  return (
    <svg className="theme-thumb" viewBox="0 0 42 26" fill="none" aria-hidden="true">
      <rect x="0.5" y="0.5" width="41" height="25" rx="4.5" fill="#FAF9F7" stroke="#A8A49D" />
      <path d="M21 1H37.5C39.7 1 41 2.3 41 4.5V21.5C41 23.7 39.7 25 37.5 25H21V1Z" fill="#252523" />
      <rect x="4" y="6" width="12" height="2.5" rx="1.25" fill="#232220" fillOpacity="0.6" />
      <rect x="4" y="12" width="13" height="5" rx="2" fill="#FFFFFF" stroke="#E5E2DC" />
      <rect x="25" y="6" width="12" height="2.5" rx="1.25" fill="#F4F2EF" fillOpacity="0.75" />
      <rect x="24" y="12" width="13" height="5" rx="2" fill="#1C1C1A" stroke="#474540" />
    </svg>
  );
}
