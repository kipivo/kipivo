import {
  createDefaultBotRuntime as defaultRuntime,
  providerRuntime as createProviderRuntime,
  type DefaultRuntimeConfig,
  type ProviderConfiguration,
  type RuntimeDependencies,
} from "@kipivo/agent-runtime";
import { integrationFetch } from "../integrations/network";
import { log } from "../observability";

const dependencies: RuntimeDependencies = {
  createEndpointFetch: integrationFetch,
  onReleaseError: () => log("error", "usage_reservation_release_failed"),
};

export function createDefaultBotRuntime(config: DefaultRuntimeConfig) {
  return defaultRuntime(config, dependencies);
}

export function providerRuntime(config: ProviderConfiguration) {
  return createProviderRuntime(config, dependencies);
}
