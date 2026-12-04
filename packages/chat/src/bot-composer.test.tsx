import { LocaleProvider } from "@kipivo/i18n";
import type { RpcOutput } from "@kipivo/protocol";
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
  const renderComposer = (bot: RpcOutput["bots"]["get"]) => (
    <LocaleProvider initialLocale="en">
      <ConsoleProvider host={host} navigation={navigation}>
        <BotComposer
          bot={bot}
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
        renderComposer({
          ...baseBot,
          defaultProjectId: "01997b37-589e-76a9-80db-71c8171a6691",
        }),
      );
    });
    expect(container.textContent).not.toContain("Attach a default project or switch to Cloud bot");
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
