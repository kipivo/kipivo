import { LocaleProvider } from "@kipivo/i18n";
import type { RpcOutput } from "@kipivo/protocol";
import { Badge } from "@kipivo/ui";
import { ThinkingLoader } from "@kipivo/ui/components/thinking-loader";
import { ThinkingState } from "@kipivo/ui/components/thinking-state";
import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { ConsoleProvider } from "@kipivo/blocks";
import { BotComposer } from "./bot-composer";

const baseBot: RpcOutput["bots"]["get"] = {
  id: "01997b37-589e-76a9-80db-71c8171a6690",
  workspaceId: "01997b37-589e-76a9-80db-71c8171a6692",
  name: "Kipivo",
  rolePrompt: "Help with engineering tasks.",
  defaultProjectId: null,
  defaultExecutor: "codex",
  defaultModel: null,
  approvalMode: "ask",
  runtimeMode: "runner_executor",
  preferredRunnerId: null,
  sandboxComputerId: null,
  requiredLabels: [],
  createdAt: "2026-12-02T00:00:00.000Z",
};

test("enables run dispatch automatically when a default project is attached to an existing bot", async () => {
  const window = new Window({ width: 1024, height: 768 });
  const container = window.document.createElement("div");
  window.document.body.append(container);
  const globals = {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    ResizeObserver: window.ResizeObserver,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const saved = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, value, writable: true });
  }
  const root = createRoot(container as unknown as HTMLElement);
  const host = {
    client: {
      baseUrl: "http://localhost:3000",
      auth: { kind: "cookie" as const },
      fetch: async () => new Response(JSON.stringify({ json: [] }), { status: 200 }),
    },
    capabilities: { copyText() {} },
    onForeground: () => () => {},
  };
  const navigation = {
    Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
      <a href={href}>{children}</a>
    ),
    navigate: async () => {},
  };
  let openedSettings = 0;
  const renderComposer = (bot: RpcOutput["bots"]["get"], project?: string) => (
    <LocaleProvider initialLocale="en">
      <ConsoleProvider host={host} navigation={navigation}>
        <BotComposer
          bot={bot}
          project={project}
          hidden={false}
          atEnd
          onOpenSettings={() => {
            openedSettings += 1;
          }}
          onJumpToLatest={() => {}}
          onSent={() => {}}
        />
      </ConsoleProvider>
    </LocaleProvider>
  );

  try {
    await act(async () => {
      root.render(renderComposer(baseBot));
    });
    expect(container.textContent).toContain("Attach a default project or switch to Cloud bot");
    expect(container.querySelector('[role="checkbox"]')).toBeNull();
    const settingsButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Bot settings",
    );
    expect(settingsButton).toBeDefined();
    await act(async () => {
      settingsButton?.click();
    });
    expect(openedSettings).toBe(1);

    await act(async () => {
      root.render(
        renderComposer(
          {
            ...baseBot,
            defaultProjectId: "01997b37-589e-76a9-80db-71c8171a6691",
          },
          "kipivo-core",
        ),
      );
    });
    expect(container.textContent).not.toContain("Attach a default project or switch to Cloud bot");
    expect(container.textContent).toContain("kipivo-core");
    const checkbox = container.querySelector('[role="checkbox"]');
    expect(checkbox).not.toBeNull();
    expect(checkbox?.getAttribute("aria-checked")).toBe("true");
  } finally {
    await act(async () => {
      root.unmount();
    });
    await window.happyDOM.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test("renders ThinkingLoader and toggles Base UI ThinkingState panel", async () => {
  const window = new Window({ width: 1024, height: 768 });
  const container = window.document.createElement("div");
  window.document.body.append(container);
  const globals = {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    ResizeObserver: window.ResizeObserver,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const saved = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, value, writable: true });
  }
  const root = createRoot(container as unknown as HTMLElement);
  try {
    await act(async () => {
      root.render(
        <div>
          <ThinkingLoader label="Searching repository" elapsedSeconds={4} />
          <ThinkingState
            title="2 execution steps"
            active
            defaultOpen={false}
            badge={
              <Badge tone="accent" pulse>
                1 active
              </Badge>
            }
            steps={[
              {
                id: "step-1",
                label: "Scanned workspace",
                status: "done",
                sources: [{ label: "packages/ui" }],
              },
              { id: "step-2", label: "Running checks", status: "active" },
            ]}
          />
        </div>,
      );
    });
    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toContain("Searching repository");
    expect(status?.textContent).toContain("4s");

    const trigger = container.querySelector("button[aria-expanded]");
    const panel = container.querySelector("[hidden]");
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(panel).not.toBeNull();
    expect(panel?.textContent).toContain("Scanned workspace");
    await act(async () => {
      trigger?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    expect(panel?.hasAttribute("hidden")).toBe(false);
    expect(container.textContent).toContain("packages/ui");
  } finally {
    await act(async () => {
      root.unmount();
    });
    await window.happyDOM.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
