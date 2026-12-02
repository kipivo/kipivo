export { HostProvider, useHost, type HostCapabilities } from "./host";
export { CommandBar, type DispatchInput, type DispatchProject } from "./command-bar";
export { AgentTimeline, type AgentTimelineProps } from "./timeline/agent-timeline";
export { DiffReviewPane, type DiffReviewPaneProps } from "./review/diff-review-pane";
export { Notice } from "./notice";
export { ConsoleNotFound } from "./console/presentation";
export { consoleParams, consoleSearch } from "./console-paths";
export {
  AccountMenu,
  ConsoleProvider,
  useConsole,
  ConsoleHubLayout,
  ConsoleLayout,
  WorkspaceIndex,
  WorkspaceShell,
  WorkspaceSwitcher,
  Projects,
  Tasks,
  Task,
  Runners,
  type ConsoleHost,
  type ConsoleNavigation,
} from "./console";
export { Bots, BotsShell, BotsEmpty, BotConversationView } from "./bots/bots";
export { useConsolePrefs } from "./store/console-prefs";
export { useConsoleUi } from "./store/console-ui";
export { BotActivity } from "./bots/bot-activity";

export { Integrations } from "./console/integrations";
export { Plugins } from "./console/plugins";

export { AccountSettings } from "./console/settings";

export { FileLibrary } from "./console/files";
export { WorkspaceRoutines } from "./console/routines";
export { QuickDispatch } from "./console/quick-dispatch";
export { PromptDispatch } from "./console/prompt-dispatch";
