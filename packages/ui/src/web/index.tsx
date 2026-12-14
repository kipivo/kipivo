import { Input as BaseInput } from "@base-ui/react/input";
import { MotionRoot, ThemeProvider, TooltipProvider, useTheme } from "@voidmix/ui";
import { Button } from "@voidmix/ui/components/button";
import { Card, CardContent, CardHeader } from "@voidmix/ui/components/card";
import { SegmentedControl } from "@voidmix/ui/components/segmented-control";
import type { ComponentProps, ReactNode } from "react";

// Re-export curated Voidmix UI primitives & AI Agent blocks (https://ui.voidmix.com/)
export {
  MotionRoot,
  ThemeProvider,
  TooltipProvider,
  useTheme,
  type MotionRootProps,
  type ThemeProviderProps,
} from "@voidmix/ui";
export { VoidmixProvider, type VoidmixProviderProps } from "@voidmix/ui/ui/voidmix-provider";
export {
  AuthCard,
  type AuthCardProps,
  type AuthMode,
  type AuthSubmitPayload,
} from "@voidmix/ui/blocks/auth-card";
export { CtaBanner, type CtaBannerProps } from "@voidmix/ui/blocks/cta-banner";
export {
  FeatureBento,
  type BentoFeatureItem,
  type FeatureBentoProps,
} from "@voidmix/ui/blocks/feature-bento";
export { HeroSection, type HeroSectionProps } from "@voidmix/ui/blocks/hero-section";
export {
  SiteFooter,
  type FooterColumn,
  type SiteFooterProps,
} from "@voidmix/ui/blocks/site-footer";
export {
  SiteHeader,
  type SiteHeaderItem,
  type SiteHeaderProps,
} from "@voidmix/ui/blocks/site-header";
export {
  ApprovalCard,
  type ApprovalCardProps,
  type ApprovalDetail,
  type ApprovalRisk,
} from "@voidmix/ui/components/approval-card";
export { Avatar, AvatarGroup, type AvatarProps } from "@voidmix/ui/components/avatar";
export { Badge, type BadgeProps, type BadgeTone } from "@voidmix/ui/components/badge";
export { Button, type ButtonProps } from "@voidmix/ui/components/button";
export {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  type CardProps,
} from "@voidmix/ui/components/card";
export {
  ChatComposer,
  type ChatComposerProps,
  type ChatModel,
} from "@voidmix/ui/components/chat-composer";
export { Checkbox, type CheckboxProps } from "@voidmix/ui/components/checkbox";
export {
  DropdownMenu,
  type DropdownMenuItem,
  type DropdownMenuProps,
} from "@voidmix/ui/components/dropdown-menu";
export { EmptyState, type EmptyStateProps } from "@voidmix/ui/components/empty-state";
export { InlineDiff, type InlineDiffProps } from "@voidmix/ui/components/inline-diff";
export { Kbd, type KbdProps } from "@voidmix/ui/components/kbd";
export { Popover, type PopoverProps } from "@voidmix/ui/components/popover";
export {
  SegmentedControl,
  type SegmentOption,
  type SegmentedControlProps,
} from "@voidmix/ui/components/segmented-control";
export { Separator, type SeparatorProps } from "@voidmix/ui/components/separator";
export { StatCard, type StatCardProps } from "@voidmix/ui/components/stat-card";
export { Switch, type SwitchProps } from "@voidmix/ui/components/switch";
export {
  TerminalLog,
  type TerminalLogLevel,
  type TerminalLogLine,
  type TerminalLogProps,
} from "@voidmix/ui/components/terminal-log";
export { TextArea, type TextAreaProps } from "@voidmix/ui/components/text-area";
export { Alert, SearchInput, Tabs } from "@voidmix/ui/controls";

export interface PanelProps extends Omit<ComponentProps<"div">, "title"> {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}

export function Panel({ title, description, actions, className, children, ...rest }: PanelProps) {
  return (
    <Card className={`flex flex-col overflow-hidden ${className ?? ""}`.trim()} {...rest}>
      {(title || actions) && (
        <CardHeader title={title} description={description} action={actions} />
      )}
      <CardContent className="flex-1 overflow-auto">{children}</CardContent>
    </Card>
  );
}

export function Input({ className, ...rest }: ComponentProps<"input">) {
  return (
    <BaseInput
      className={`w-full rounded-control border border-input bg-background px-3 py-2 text-sm text-foreground transition-colors outline-none placeholder:text-muted-foreground focus:border-ring focus:ring-2 focus:ring-ring/25 focus-visible:outline-2 focus-visible:outline-ring/60 ${className ?? ""}`.trim()}
      {...rest}
    />
  );
}

export function StatusDot({ active }: { active: boolean }) {
  return (
    <span
      aria-hidden
      className={`inline-block size-2 rounded-full ${active ? "bg-success" : "bg-muted-foreground/50"}`}
    />
  );
}

export function BrandMark({ className = "size-5" }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`grid shrink-0 grid-cols-2 gap-0.5 rounded-md bg-foreground p-1 text-background shadow-xs ${className}`}
    >
      <span className="rounded-[1.5px] bg-ring" />
      <span className="rounded-[1.5px] bg-current opacity-40" />
      <span className="rounded-[1.5px] bg-current opacity-40" />
      <span className="rounded-[1.5px] bg-current" />
    </span>
  );
}

export type ThemeChoice = "light" | "dark" | "system";

function ThemeIcon({ mode }: { mode: ThemeChoice }) {
  if (mode === "light") {
    return (
      <svg
        aria-hidden="true"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
      </svg>
    );
  }
  if (mode === "dark") {
    return (
      <svg
        aria-hidden="true"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
      </svg>
    );
  }
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <path d="M8 21h8m-4-4v4" />
    </svg>
  );
}

export function ThemeToggle({
  label,
  labels,
  className,
}: {
  label: string;
  labels: { light: string; dark: string; system: string };
  className?: string;
}) {
  const { theme, setTheme } = useTheme();
  const current: ThemeChoice =
    theme === "light" || theme === "dark" || theme === "system" ? theme : "system";
  const next: ThemeChoice =
    current === "system" ? "light" : current === "light" ? "dark" : "system";
  const title = `${label}: ${labels[current]}`;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={`size-8 p-0 text-muted-foreground hover:text-foreground ${className ?? ""}`.trim()}
      aria-label={title}
      title={title}
      onClick={() => setTheme(next)}
    >
      <ThemeIcon mode={current} />
    </Button>
  );
}

export function ThemeSegmented({
  label,
  labels,
}: {
  label: string;
  labels: { light: string; dark: string; system: string };
}) {
  const { theme, setTheme } = useTheme();
  const current: ThemeChoice =
    theme === "light" || theme === "dark" || theme === "system" ? theme : "system";
  return (
    <SegmentedControl<ThemeChoice>
      size="sm"
      aria-label={label}
      value={current}
      onChange={(next) => setTheme(next)}
      options={[
        { value: "light", label: labels.light },
        { value: "dark", label: labels.dark },
        { value: "system", label: labels.system },
      ]}
    />
  );
}

export function AppThemeRoot({
  children,
  initialTheme,
}: {
  children: ReactNode;
  initialTheme?: string;
}) {
  return (
    <ThemeProvider
      attribute="data-theme"
      defaultTheme="system"
      initialTheme={initialTheme}
      enableSystem
      storage="both"
      storageKey="kipivo.theme"
      disableTransitionOnChange
    >
      <MotionRoot>
        <TooltipProvider>{children}</TooltipProvider>
      </MotionRoot>
    </ThemeProvider>
  );
}

export {
  AgentWorkspace,
  AgentComposer,
  ComposerInput,
  MessageList,
  MessageBubble,
  MessageActions,
  MessageAttribution,
  ThinkingIndicator,
  ResponseComparison,
  ApprovalPreview,
} from "@voidmix/ui/agent/workspace";
export {
  ModelPicker,
  SecretField,
  PathPicker,
  KeyValueEditor,
  CronEditor,
  UnsavedChangesDialog,
} from "@voidmix/ui/settings-fields";
export { Select } from "@voidmix/ui/components/select";
export { Dialog } from "@voidmix/ui/components/dialog";
export { Drawer } from "@voidmix/ui/components/drawer";
export { TextField } from "@voidmix/ui/components/text-field";
export {
  SettingsLayout,
  SettingsNavigation,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  type SettingsItem,
} from "@voidmix/ui/settings";

export { AppDocument, documentHead } from "./document.js";
