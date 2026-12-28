import { createFileRoute } from "@tanstack/react-router";
import type { AccountTab } from "../features/console/account-dialog.js";
import { ConsolePage } from "../features/console/console-page.js";
import type { ConsoleSection } from "../features/console/console-sidebar.js";

function parseAccountTab(value: unknown): AccountTab | undefined {
  if (
    value === "profile" ||
    value === "preferences" ||
    value === "security" ||
    value === "linked"
  ) {
    return value;
  }
  return undefined;
}

function parseSection(value: unknown, account?: unknown): ConsoleSection | undefined {
  if (value === "overview" || value === "sessions" || value === "services" || value === "device") {
    return value;
  }
  if (account === "sessions") {
    return "sessions";
  }
  return undefined;
}

export const Route = createFileRoute("/console")({
  validateSearch: ({
    error,
    verified,
    account,
    section,
  }): {
    error?: string;
    verified?: boolean;
    account?: AccountTab;
    section?: ConsoleSection;
  } => {
    const tab = parseAccountTab(account);
    const parsedSection = parseSection(section, account);
    return {
      ...(typeof error === "string" && error ? { error } : {}),
      ...(verified === "1" || verified === 1 || verified === true ? { verified: true } : {}),
      ...(tab ? { account: tab } : {}),
      ...(parsedSection ? { section: parsedSection } : {}),
    };
  },
  headers: () => ({
    "Content-Security-Policy": "frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
  }),
  component: ConsoleRoute,
});

function ConsoleRoute() {
  const { error, verified, account, section } = Route.useSearch();
  return (
    <ConsolePage
      callbackError={error}
      verified={verified}
      initialAccountTab={account}
      initialSection={section}
    />
  );
}
