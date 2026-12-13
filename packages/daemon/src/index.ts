export {
  ExternalCliAdapter,
  type ExternalCliAdapterOptions,
  type ExternalCliFlavor,
} from "./adapters/external-cli-harness.js";
export { HostLinkConnector, type HostLinkConnectorOptions } from "@kipivo/link";
export {
  McpClientRuntime,
  type McpCallOutcome,
  type McpRuntimeServerConfig,
} from "./adapters/mcp-client.js";
export {
  PiHarnessAdapter,
  readTranscriptRecords,
  type PiHarnessAdapterOptions,
  type TranscriptRecord,
} from "./adapters/pi-harness.js";
export {
  ProactiveOrchestrator,
  type DecisionProvider,
  type NotificationCandidate,
  type NotificationEvaluation,
  type NotificationOutcome,
  type NotificationPolicyConfig,
  type ProactiveOrchestratorOptions,
} from "./assistant/proactive.js";
export { ProviderRegistry, type ProviderProfileStatus } from "./adapters/provider-config.js";
export {
  RoutineScheduler,
  type RoutineSchedulerOptions,
  type RoutineSchedulerStats,
  type RoutineSchedulerStep,
  type RoutineTriggerResult,
} from "./runtime/routine-scheduler.js";
export { LocalRunnerClient, type LocalRunnerOptions } from "./adapters/runner-process.js";
export {
  startDaemon,
  type DaemonRuntimeInfo,
  type RunningDaemon,
  type StartDaemonOptions,
} from "./runtime/server.js";
export {
  installDaemonServiceFile,
  renderDaemonServiceSpec,
  uninstallDaemonServiceFile,
  type DaemonServiceSpec,
  type RenderDaemonServiceOptions,
  type ServicePlatform,
} from "./runtime/service-installer.js";
export {
  defaultSkillDiscoveryRoots,
  discoverSkillsIntoRegistry,
  type SkillDiscoveryRoot,
} from "./adapters/skills-loader.js";
