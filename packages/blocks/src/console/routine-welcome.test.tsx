import { LocaleProvider, type Locale } from "@kipivo/i18n";
import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { RoutineWelcome, type RoutineDraft } from "./routine-welcome";

function renderHtml(locale: Locale) {
  return renderToStaticMarkup(
    <LocaleProvider initialLocale={locale}>
      <RoutineWelcome onSelectTemplate={() => {}} />
    </LocaleProvider>,
  );
}

test("renders 6 schedule templates in English and Chinese", () => {
  const en = renderHtml("en");
  expect(en).toContain("Schedule tasks");
  expect(en).toContain("Daily PR &amp; commit digest");
  expect(en).toContain("Weekly dependency &amp; security check");
  expect(en).toContain("Build &amp; test health check");
  expect(en).toContain("Weekly engineering recap");
  expect(en).toContain("Error &amp; anomaly patrol");
  expect(en).toContain("Docs &amp; API drift check");
  expect(en.match(/<button /g)).toHaveLength(6);

  const zh = renderHtml("zh");
  expect(zh).toContain("安排定时任务");
  expect(zh).toContain("每日变更与 PR 简报");
  expect(zh).toContain("每周依赖与安全巡检");
  expect(zh).toContain("构建与测试回归巡检");
  expect(zh).toContain("每周工程进展周报");
  expect(zh).toContain("异常与错误定时巡查");
  expect(zh).toContain("文档与接口一致性检查");
  expect(zh.match(/<button /g)).toHaveLength(6);
});

test("clicking a template passes its name, cron, and prompt draft", async () => {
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
  const picked: RoutineDraft[] = [];

  try {
    await act(async () => {
      root.render(
        <LocaleProvider initialLocale="en">
          <RoutineWelcome onSelectTemplate={(draft) => picked.push(draft)} />
        </LocaleProvider>,
      );
    });
    const first = container.querySelector("button");
    expect(first).not.toBeNull();
    await act(async () => {
      first?.click();
    });
    expect(picked).toHaveLength(1);
    expect(picked[0]).toEqual({
      name: "Daily PR & commit digest",
      cron: "0 9 * * 1-5",
      prompt:
        "Review commits and changes since the last workday, summarize key updates, highlight risky changes, and list open items that need attention.",
      onlyNotifyOnChange: false,
    });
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
