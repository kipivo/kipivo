import { LocaleProvider } from "@kipivo/i18n";
import type { RpcInput, RpcOutput } from "@kipivo/protocol";
import { expect, test } from "bun:test";
import {
  Window,
  type HTMLElement as TestElement,
  type HTMLInputElement as TestInput,
} from "happy-dom";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { RenderHostProvider } from "./render-host";
import { DiffReviewPane } from "./review/diff-review-pane";
import { AgentTimeline } from "./timeline/agent-timeline";

const run = {
  id: "01997b37-589e-76a9-80db-71c8171a6690",
  taskId: "01997b37-589e-76a9-80db-71c8171a6691",
  parentRunId: null,
  runnerId: null,
  executor: "mock",
  model: null,
  branch: null,
  baseSha: null,
  headSha: "abcdef0000000000000000000000000000000000",
  mergedSha: null,
  status: "running",
  feedback: null,
  summary: null,
  errorCode: null,
  createdAt: "2026-11-30T00:00:00.000Z",
  startedAt: null,
  finishedAt: null,
} satisfies RpcOutput["runs"]["get"];

async function withDom(
  testView: (dom: {
    window: Window;
    render: (node: ReactNode) => Promise<void>;
    get: <T extends TestElement = TestElement>(selector: string) => T;
    scroll: (area: TestElement, top: number) => Promise<void>;
    resizeRow: (row: TestElement, height: number) => Promise<void>;
  }) => Promise<void>,
) {
  const window = new Window({ width: 1280, height: 800 });
  const { resizeRow, restoreLayout } = mockLayout(window);
  const container = window.document.createElement("div");
  window.document.body.append(container);
  const globals = {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node,
    getComputedStyle: window.getComputedStyle.bind(window),
    MutationObserver: window.MutationObserver,
    ResizeObserver: window.ResizeObserver,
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
    await testView({
      window,
      get<T extends TestElement>(selector: string) {
        const element = container.querySelector<T>(selector);
        if (!element) throw new Error(`Missing ${selector}`);
        return element;
      },
      async render(node) {
        await act(async () => {
          root.render(
            <LocaleProvider initialLocale="en">
              <RenderHostProvider copyText={() => {}}>{node}</RenderHostProvider>
            </LocaleProvider>,
          );
        });
      },
      async scroll(area, top) {
        await act(async () => {
          area.scrollTop = top;
        });
      },
      async resizeRow(row, height) {
        await act(async () => resizeRow(row, height));
      },
    });
  } finally {
    await act(async () => root.unmount());
    await window.happyDOM.close();
    restoreLayout();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test("a 5,200-line diff keeps both layouts bounded and extends a comment across scroll windows", async () => {
  await import("./review/diff-highlight");
  const source = Array.from({ length: 5200 }, (_, i) => `+const value${i + 1} = ${i + 1};`);
  const content = [
    "diff --git a/large.ts b/large.ts",
    "--- a/large.ts",
    "+++ b/large.ts",
    "@@ -0,0 +1,5200 @@",
    ...source,
    "diff --git a/small.txt b/small.txt",
    "--- a/small.txt",
    "+++ b/small.txt",
    "@@ -0,0 +1 @@",
    "+other file",
  ].join("\n");
  await withDom(async ({ window, render, get, scroll }) => {
    const approvals: RpcInput["runs"]["approve"][] = [];
    await render(
      <DiffReviewPane
        run={{ ...run, status: "awaiting_review" }}
        artifacts={[{ kind: "diff", content, truncated: false }]}
        onApprove={(input) => void approvals.push(input)}
        onReject={() => {}}
      />,
    );
    const pane = get('[aria-keyshortcuts="J K C A R"]');
    const diff = () => get('section[aria-label="large.ts"] [role="region"]');
    const comment = (line: number) =>
      get(`[data-review-comment][aria-label="Add line comment · After ${line}"]`);
    const shortcut = (key: string, target: TestElement = pane) =>
      act(
        async () =>
          void target.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true })),
      );
    expect(diff().querySelectorAll("[data-review-comment]").length).toBeLessThan(60);
    expect(diff().querySelectorAll("*").length).toBeLessThan(500);
    expect(diff().textContent).not.toContain("value5200");
    expect(diff().querySelector(".font-semibold.text-accent-foreground")?.textContent).toBe(
      "const",
    );

    const pager = get('nav[aria-label="Unified diff"]');
    const clickPage = (label: string) =>
      act(async () => {
        const button = [...pager.querySelectorAll("button")].find(
          (item) => item.textContent === label,
        );
        button!.click();
      });
    await clickPage("Next lines");
    expect(pager.querySelector('[role="status"]')?.textContent).toContain("501–1000");
    await clickPage("Previous lines");
    expect(pager.querySelector('[role="status"]')?.textContent).toContain("1–500");

    await shortcut("c", comment(1));
    expect(pane.querySelectorAll('input[type="number"]')).toHaveLength(2);
    await scroll(diff(), (4900 + 3) * 24);
    expect(diff().querySelectorAll("[data-review-comment]").length).toBeLessThan(60);
    expect(diff().textContent).not.toContain("value1 =");
    await act(async () => {
      comment(4900).dispatchEvent(
        new window.MouseEvent("click", { bubbles: true, shiftKey: true }),
      );
    });
    expect(
      Array.from(pane.querySelectorAll<TestInput>('input[type="number"]'), (input) => input.value),
    ).toEqual(["1", "4900"]);
    await act(async () => {
      const back = [...get("form").querySelectorAll("button")].find(
        (button) => button.textContent === "Back",
      )!;
      back.click();
    });
    await shortcut("j");
    expect(get('button[title="small.txt"]').getAttribute("aria-current")).toBe("true");
    await shortcut("k");
    expect(get('button[title="large.ts"]').getAttribute("aria-current")).toBe("true");
    await act(async () => {
      const split = [...get('[aria-label="Diff view"]').querySelectorAll("button")].find(
        (button) => button.textContent === "Split",
      )!;
      split.click();
    });
    expect(diff().querySelectorAll("tbody tr").length).toBeLessThan(60);
    await scroll(diff(), (5100 + 3) * 24);
    expect(comment(5100).closest("tr")).not.toBeNull();
    expect(diff().querySelectorAll("tbody tr").length).toBeLessThan(60);
    await shortcut("a");
    expect(approvals).toEqual([{ runId: run.id, headSha: run.headSha, deliveryMode: "squash" }]);
    const reject = [...pane.querySelectorAll("button")].find(
      (button) => button.textContent === "Send back",
    )!;
    let rejectClicks = 0;
    reject.addEventListener("click", () => rejectClicks++);
    await shortcut("r");
    expect(rejectClicks).toBe(1);
  });
});

type Event = RpcOutput["listEvents"][number];
const detail = "Captured output\n".repeat(24);
function steps(count: number): Event[] {
  return Array.from({ length: count }, (_, i) => ({
    seq: i + 1,
    kind: "tool.started",
    payload: { toolCallId: `tool-${i + 1}`, title: `Tool ${i + 1}`, detail, status: "pending" },
  }));
}

// Happy DOM has no layout engine or ResizeObserver delivery.
function mockLayout(window: Window) {
  const position = new WeakMap<TestElement, number>();
  const heights = new WeakMap<TestElement, number>();
  const observers = new Set<LayoutObserver>();
  class LayoutObserver {
    readonly targets = new Set<TestElement>();

    constructor(readonly notify: (entries: { target: TestElement }[]) => void) {}

    observe(target: TestElement) {
      this.targets.add(target);
      observers.add(this);
    }

    unobserve(target: TestElement) {
      this.targets.delete(target);
      if (!this.targets.size) observers.delete(this);
    }

    disconnect() {
      this.targets.clear();
      observers.delete(this);
    }
  }
  Object.defineProperty(window, "ResizeObserver", { value: LayoutObserver });

  const isViewport = (element: TestElement) => element.getAttribute("role") === "region";
  const stepsLabel = "Run timeline";
  const maxScroll = (element: TestElement) =>
    Math.max(0, element.scrollHeight - element.clientHeight);
  const layout = {
    clientHeight: {
      configurable: true,
      get(this: TestElement) {
        if (!isViewport(this)) return 0;
        const label = this.getAttribute("aria-label");
        if (label === stepsLabel) return 420;
        return this.querySelector("ol") ? 320 : 448;
      },
    },
    offsetHeight: {
      configurable: true,
      get(this: TestElement) {
        return heights.get(this) ?? (Number.parseFloat(this.style.height) || defaultHeight(this));
      },
    },
    scrollHeight: {
      configurable: true,
      get(this: TestElement) {
        if (!isViewport(this)) return 0;
        const rows = this.querySelector("ol, tbody, pre > code")?.children ?? [];
        return Array.from(rows).reduce(
          (height, row) => height + (row as TestElement).offsetHeight,
          0,
        );
      },
    },
    scrollTop: {
      configurable: true,
      get(this: TestElement) {
        return Math.min(position.get(this) ?? 0, maxScroll(this));
      },
      set(this: TestElement, value: number) {
        const next = Math.min(Math.max(0, value), maxScroll(this));
        if (next === this.scrollTop) return;
        position.set(this, next);
        queueMicrotask(() => {
          if (this.isConnected) this.dispatchEvent(new window.Event("scroll"));
        });
      },
    },
  };
  const prototype = window.HTMLElement.prototype;
  const descriptors = Object.keys(layout).map(
    (key) => [key, Object.getOwnPropertyDescriptor(prototype, key)] as const,
  );
  Object.defineProperties(prototype, layout);
  function defaultHeight(row: TestElement) {
    if (row.tagName === "TR" && row.getAttribute("aria-hidden") === "true") {
      return (row.firstElementChild as TestElement).offsetHeight;
    }
    if (row.tagName !== "LI") return 24;
    return row.closest('[role="region"]')?.getAttribute("aria-label") === stepsLabel ? 60 : 50;
  }
  return {
    resizeRow(row: TestElement, height: number) {
      heights.set(row, height);
      observers.forEach((observer) => {
        if (observer.targets.has(row)) observer.notify([{ target: row }]);
      });
    },
    restoreLayout() {
      for (const [key, descriptor] of descriptors) {
        if (descriptor) Object.defineProperty(prototype, key, descriptor);
        else Reflect.deleteProperty(prototype, key);
      }
    },
  };
}

test("a live timeline keeps 600+ events bounded, follows only when pinned and restores expanded rows", async () => {
  await withDom(async ({ render, get, scroll }) => {
    const viewport = () => get('[aria-label="Run timeline"][role="region"]');
    const row = (seq: number) => get(`li[aria-posinset="${seq}"]`);
    const update = (count: number) => render(<AgentTimeline run={run} events={steps(count)} />);
    await update(600);
    expect(viewport().querySelectorAll("li").length).toBeLessThan(30);
    expect(row(600).textContent).toContain("Tool 600");
    expect(viewport().scrollTop).toBe(viewport().scrollHeight - viewport().clientHeight);
    await update(601);
    expect(row(601).textContent).toContain("Tool 601");
    expect(viewport().scrollTop).toBe(viewport().scrollHeight - viewport().clientHeight);

    await scroll(viewport(), 60 * 100);
    const target = () => row(101).querySelector("button")!;
    expect(target().getAttribute("aria-expanded")).toBe("false");
    await act(async () => target().click());
    expect(target().getAttribute("aria-expanded")).toBe("true");
    expect(row(101).querySelector("pre")?.textContent).toBe(detail);
    await update(602);
    expect(viewport().scrollTop).toBe(60 * 100);
    expect(viewport().textContent).not.toContain("Tool 602");
    await scroll(viewport(), viewport().scrollHeight);
    expect(viewport().querySelectorAll('[aria-posinset="101"]')).toHaveLength(0);
    await scroll(viewport(), 60 * 100);
    expect(target().getAttribute("aria-expanded")).toBe("true");
    await act(async () => target().click());
    expect(target().getAttribute("aria-expanded")).toBe("false");
    expect(row(101).querySelector("pre")).toBeNull();
  });
});

test("timeline row measurements preserve the reading position and the pinned bottom", async () => {
  await withDom(async ({ render, get, scroll, resizeRow }) => {
    await render(<AgentTimeline run={run} events={steps(600)} />);
    const viewport = get('[aria-label="Run timeline"][role="region"]');
    const row = (seq: number) => get(`li[aria-posinset="${seq}"]`);

    await scroll(viewport, 60 * 100);
    await resizeRow(row(99), 160);
    expect(viewport.scrollTop).toBe(60 * 100 + 100);
    expect(row(101).textContent).toContain("Tool 101");

    await scroll(viewport, viewport.scrollHeight);
    await resizeRow(row(600), 160);
    expect(viewport.scrollTop).toBe(viewport.scrollHeight - viewport.clientHeight);
    expect(row(600).textContent).toContain("Tool 600");
  });
});

test("expanding a 550-event tool group also keeps its DOM bounded", async () => {
  const events = steps(550).map((step) => ({
    ...step,
    kind: "tool.completed",
    payload: { toolCallId: `tool-${step.seq}`, title: `Tool ${step.seq}`, status: "completed" },
  }));
  await withDom(async ({ window, render, get, scroll, resizeRow }) => {
    await render(<AgentTimeline run={{ ...run, status: "awaiting_review" }} events={events} />);
    const group = get("ol li details");
    expect(group.textContent).toContain("550 tool steps");
    expect(group.querySelectorAll("li")).toHaveLength(0);
    await act(async () => {
      group.querySelector("summary")!.click();
      await window.happyDOM.waitUntilComplete();
    });
    const list = get('[role="region"][aria-label="550 tool steps"]');
    expect(list.querySelectorAll("li").length).toBeLessThan(30);
    await resizeRow(get('li[aria-setsize="1"]'), 500);
    expect(get('[aria-label="Run timeline"][role="region"]').scrollTop).toBe(0);
    await scroll(list, 50 * 542);
    expect(list.textContent).toContain("Tool 550");
    expect(list.querySelectorAll("li").length).toBeLessThan(30);
    await act(async () => {
      group.querySelector("summary")!.click();
      await window.happyDOM.waitUntilComplete();
    });
    expect(group.querySelectorAll("li")).toHaveLength(0);
  });
});
