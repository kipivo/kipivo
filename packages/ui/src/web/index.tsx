import { Input as BaseInput } from "@base-ui/react/input";
import { Card, CardContent, CardHeader } from "@voidmix/ui/components/card";
import type { ComponentProps, ReactNode } from "react";

// Re-export curated Voidmix UI primitives & AI Agent blocks (https://ui.voidmix.com/)
export { VoidmixProvider, type VoidmixProviderProps } from "@voidmix/ui/ui/voidmix-provider";
export {
  AuthCard,
  type AuthCardProps,
  type AuthMode,
  type AuthSubmitPayload,
} from "@voidmix/ui/blocks/auth-card";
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
export { EmptyState, type EmptyStateProps } from "@voidmix/ui/components/empty-state";
export { InlineDiff, type InlineDiffProps } from "@voidmix/ui/components/inline-diff";
export {
  TerminalLog,
  type TerminalLogLevel,
  type TerminalLogLine,
  type TerminalLogProps,
} from "@voidmix/ui/components/terminal-log";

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
      className={`w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-ring ${className ?? ""}`.trim()}
      {...rest}
    />
  );
}

export function StatusDot({ active }: { active: boolean }) {
  return (
    <span
      aria-hidden
      className={`inline-block size-2 rounded-full ${active ? "bg-emerald-500" : "bg-muted-foreground/50"}`}
    />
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
export { SettingsLayout } from "@voidmix/ui/settings";

export { AppDocument, documentHead } from "./document.js";
