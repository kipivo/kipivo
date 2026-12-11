import type { ButtonHTMLAttributes, HTMLAttributes, InputHTMLAttributes, ReactNode } from "react";
import { tokens } from "../tokens/index.js";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "danger" | "ghost";
  size?: "sm" | "md";
}

export function Button({
  variant = "secondary",
  size = "md",
  style,
  children,
  ...rest
}: ButtonProps) {
  const bg =
    variant === "primary"
      ? tokens.color.accent
      : variant === "danger"
        ? tokens.color.danger
        : variant === "ghost"
          ? "transparent"
          : tokens.color.bgElevated;

  return (
    <button
      type="button"
      style={{
        background: bg,
        color: variant === "primary" || variant === "danger" ? "#ffffff" : tokens.color.textPrimary,
        border:
          variant === "ghost"
            ? "1px solid transparent"
            : `1px solid ${variant === "primary" ? tokens.color.accent : tokens.color.borderSubtle}`,
        borderRadius: tokens.radius.sm,
        padding: size === "sm" ? "5px 10px" : "8px 14px",
        fontFamily: tokens.font.sans,
        fontSize: size === "sm" ? "12px" : "13px",
        fontWeight: 500,
        cursor: rest.disabled ? "not-allowed" : "pointer",
        opacity: rest.disabled ? 0.55 : 1,
        ...style,
      }}
      {...rest}
    >
      {children}
    </button>
  );
}

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: "neutral" | "accent" | "success" | "warning" | "danger";
}

export function Badge({ tone = "neutral", style, children, ...rest }: BadgeProps) {
  const toneColor =
    tone === "accent"
      ? tokens.color.accent
      : tone === "success"
        ? tokens.color.success
        : tone === "warning"
          ? tokens.color.warning
          : tone === "danger"
            ? tokens.color.danger
            : tokens.color.textSecondary;

  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "5px",
        padding: "2px 8px",
        borderRadius: "999px",
        fontSize: "11px",
        fontWeight: 600,
        color: toneColor,
        border: `1px solid ${tokens.color.borderSubtle}`,
        background: tokens.color.bgElevated,
        fontFamily: tokens.font.mono,
        ...style,
      }}
      {...rest}
    >
      {children}
    </span>
  );
}

export interface PanelProps extends HTMLAttributes<HTMLDivElement> {
  title?: string;
  actions?: ReactNode;
}

export function Panel({ title, actions, style, children, ...rest }: PanelProps) {
  return (
    <div
      style={{
        background: tokens.color.bgSurface,
        border: `1px solid ${tokens.color.borderSubtle}`,
        borderRadius: tokens.radius.md,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        ...style,
      }}
      {...rest}
    >
      {(title || actions) && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "8px 12px",
            borderBottom: `1px solid ${tokens.color.borderSubtle}`,
            background: tokens.color.bgElevated,
          }}
        >
          <span
            style={{
              fontSize: "12px",
              fontWeight: 600,
              color: tokens.color.textPrimary,
              fontFamily: tokens.font.sans,
            }}
          >
            {title}
          </span>
          {actions}
        </div>
      )}
      <div style={{ padding: "12px", flex: 1, overflow: "auto" }}>{children}</div>
    </div>
  );
}

export function Input({ style, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      style={{
        width: "100%",
        boxSizing: "border-box",
        background: tokens.color.bgCanvas,
        color: tokens.color.textPrimary,
        border: `1px solid ${tokens.color.borderSubtle}`,
        borderRadius: tokens.radius.sm,
        padding: "8px 10px",
        fontSize: "13px",
        fontFamily: tokens.font.sans,
        outline: "none",
        ...style,
      }}
      {...rest}
    />
  );
}

export function StatusDot({ active }: { active: boolean }) {
  return (
    <span
      style={{
        display: "inline-block",
        width: "8px",
        height: "8px",
        borderRadius: "50%",
        background: active ? tokens.color.success : tokens.color.textMuted,
      }}
    />
  );
}
