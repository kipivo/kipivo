import { LocaleProvider, type Locale } from "@kipivo/i18n";
import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { BotWelcome } from "./bot-welcome";

function renderHtml(locale: Locale, props: Parameters<typeof BotWelcome>[0]) {
  return renderToStaticMarkup(
    <LocaleProvider initialLocale={locale}>
      <BotWelcome {...props} />
    </LocaleProvider>,
  );
}

test("renders project-bound welcome message and 4 starter prompts in English and Chinese", () => {
  const bot = {
    name: "Repo Helper",
    rolePrompt: "",
    defaultProjectId: "01997b37-589e-76a9-80db-71c8171a6691",
    defaultExecutor: "codex",
    defaultModel: "gpt-5.4",
  };
  const en = renderHtml("en", { bot, project: "kipivo", onPickPrompt() {} });
  expect(en).toContain("How can Repo Helper help?");
  expect(en).toContain("Connected to kipivo.");
  expect(en).toContain("gpt-5.4");
  expect(en).toContain("Explore codebase");
  expect(en).toContain("Investigate a bug");
  expect(en).toContain("Review recent changes");
  expect(en).toContain("Plan a feature");
  expect(en.match(/<button /g)).toHaveLength(4);

  const zh = renderHtml("zh", { bot, project: "kipivo", onPickPrompt() {} });
  expect(zh).toContain("需要 Repo Helper 帮你做什么？");
  expect(zh).toContain("已关联项目 kipivo");
  expect(zh).toContain("梳理代码结构");
  expect(zh).toContain("排查并修复问题");
  expect(zh).toContain("走查近期变更");
  expect(zh).toContain("规划功能实现");
  expect(zh.match(/<button /g)).toHaveLength(4);
});

test("renders general welcome message, role prompt, and 3 starter prompts without a project", () => {
  const bot = {
    name: "Writer",
    rolePrompt: "Keep summaries concise and structured.",
    defaultProjectId: null,
    defaultExecutor: "codex",
    defaultModel: null,
  };
  const en = renderHtml("en", { bot, onPickPrompt() {} });
  expect(en).toContain("How can Writer help?");
  expect(en).toContain("Keep summaries concise and structured.");
  expect(en).toContain("codex");
  expect(en).toContain("Break down a task");
  expect(en).toContain("Draft a technical brief");
  expect(en).toContain("Summarize &amp; review");
  expect(en.match(/<button /g)).toHaveLength(3);

  const zh = renderHtml("zh", { bot, onPickPrompt() {} });
  expect(zh).toContain("需要 Writer 帮你做什么？");
  expect(zh).toContain("拆解任务计划");
  expect(zh).toContain("起草技术方案");
  expect(zh).toContain("整理要点与结论");
  expect(zh.match(/<button /g)).toHaveLength(3);
});

test("clicking a starter prompt invokes onPickPrompt with its full prompt text", async () => {
  const window = new Window({ width: 1024, height: 768 });
  const container = window.document.createElement("div");
  window.document.body.append(container);
  const globals = {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const saved = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, value, writable: true });
  }
  const root = createRoot(container as unknown as HTMLElement);
  const picked: string[] = [];

  try {
    await act(async () => {
      root.render(
        <LocaleProvider initialLocale="en">
          <BotWelcome
            bot={{
              name: "Coder",
              rolePrompt: "",
              defaultProjectId: "01997b37-589e-76a9-80db-71c8171a6691",
              defaultExecutor: "codex",
              defaultModel: null,
            }}
            project="kipivo"
            onPickPrompt={(text) => picked.push(text)}
          />
        </LocaleProvider>,
      );
    });
    const first = container.querySelector("button");
    expect(first).not.toBeNull();
    await act(async () => {
      first?.click();
    });
    expect(picked).toEqual([
      "Summarize the repository architecture, key modules, and how to run tests locally.",
    ]);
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
