import { test } from "node:test";
import assert from "node:assert/strict";
import { createStreamStore } from "../src/stores/stream-store.ts";
import { createWorkspaceStore } from "../src/stores/workspace-store.ts";
import { createNavigationStore } from "../src/stores/navigation-store.ts";
import { createBotPaneStore } from "../src/stores/bot-pane-store.ts";
import { createCockpitStore } from "../src/stores/cockpit-store.ts";

test("workspace switches publish one clean snapshot and reject late data", () => {
  const { store, changeWorkspace, applySnapshot } = createWorkspaceStore();
  changeWorkspace("ws1", "r1");
  const events = [];
  store.subscribe((state) => events.push(state));
  const snapshot = {
    projects: [{ id: "p1" }],
    runs: [{ id: "r1" }, { id: "r2" }],
    memory: [],
    goals: [],
    checkpoints: [],
    inbox: { pending: [{ id: "a1" }] },
  };
  applySnapshot("ws1", snapshot);
  assert.equal(events.length, 1);
  assert.equal(events[0].activeRunId, "r1");
  changeWorkspace("ws2", "r3");
  applySnapshot("ws1", snapshot);
  assert.equal(events.length, 2);
  assert.equal(events[1].activeRunId, "r3");
  assert.deepEqual(events[1].projects, []);
  assert.deepEqual(events[1].inbox.pending, []);
  assert.deepEqual(createWorkspaceStore().store.getState().runs, []);
});

test("stream flush is atomic and keeps unrelated selectors stable", () => {
  const store = createStreamStore();
  const other = createStreamStore();
  const { flush, appendRunMessage, startTool, finishTool } = store.getState();
  let changed = 0;
  store.subscribe(() => changed++);
  const batch = (tokens = [], terminals = []) =>
    flush({ tokenDeltasByRun: new Map(tokens), ptyDeltasById: new Map(terminals) });
  batch([["r1", "hello"]], [["pty", "test"]]);
  assert.equal(changed, 1);
  const first = store.getState();
  batch([["r2", "other"]]);
  assert.equal(store.getState().messagesByRun.r1, first.messagesByRun.r1);
  assert.equal(store.getState().ptyScreensById, first.ptyScreensById);
  batch([["r1", " world"]]);
  assert.deepEqual(store.getState().messagesByRun.r1, ["[agent] hello world"]);
  appendRunMessage("r1", "command");
  batch([["r1", "answer"]]);
  assert.equal(store.getState().messagesByRun.r1.length, 3);
  startTool("r1", { id: "tool", toolName: "fixture", status: "running", argsPreview: "" });
  finishTool("r1", "tool", false);
  assert.equal(store.getState().toolCardsByRun.r1[0].status, "done");
  assert.deepEqual(other.getState().messagesByRun, {});
  assert.deepEqual(other.getState().toolCardsByRun, {});
});

test("desktop navigation preserves workspace and bot context across desk toggles and each cockpit owns its UI", () => {
  const nav = createNavigationStore();
  nav.openDestination({ botId: "bot1" });
  nav.selectWorkspace("ws", "p");
  assert.deepEqual(nav.store.getState(), {
    deskOpen: false,
    destination: { botId: "bot1" },
    selected: { workspaceId: "ws", projectId: "p" },
  });
  nav.setDeskOpen(true);
  assert.deepEqual(nav.store.getState(), {
    deskOpen: true,
    destination: { botId: "bot1" },
    selected: { workspaceId: "ws", projectId: "p" },
  });
  nav.selectWorkspace();
  assert.equal(nav.store.getState().deskOpen, false);
  assert.equal(nav.store.getState().selected, undefined);
  const seed = { onboardingDone: true, botsOpen: false };
  const previous = createCockpitStore(seed);
  previous.setPromptInput("unsent");
  previous.setPinnedModel("A");
  previous.setPanel("account");
  previous.setPanel("setup");
  assert.equal(previous.store.getState().onboardingDone, true);
  previous.setPanel(null);
  assert.equal(previous.store.getState().promptInput, "unsent");
  const other = createCockpitStore(seed).store.getState();
  assert.equal(other.promptInput, "");
  assert.equal(other.pinnedModel, undefined);
  assert.equal(other.panel, null);
});

test("thread changes publish draft, model and scope together and clear the previous task", () => {
  const pane = createBotPaneStore();
  const first = pane.store.getState().choice;
  pane.setAttachments([{ name: "first" }]);
  pane.setProposal({ projectId: "p1" });
  pane.setSmart(true);
  pane.setSearch("previous");
  const changes = [];
  pane.store.subscribe((next) => changes.push(next));
  pane.restore({
    bot: { id: "b2" },
    thread: "t2",
    threads: [],
    turns: [],
    draft: "second",
    choice: { selection: "model2", pinned: "" },
    projectIds: [],
  });
  pane.pinRevision(first, "stale");
  assert.equal(changes.length, 1);
  const [state] = changes;
  assert.equal(state.draft, "second");
  assert.equal(state.thread, "t2");
  assert.equal(state.choice.selection, "model2");
  assert.deepEqual(state.projectIds, []);
  assert.deepEqual(state.attachments, []);
  assert.equal(state.proposal, undefined);
  assert.equal(state.smart, false);
  assert.equal(state.search, "");
  const turn = { id: "turn", threadId: "t2", botId: "b2", question: "question" };
  pane.append(turn, "next");
  pane.append(turn, "next");
  assert.equal(pane.store.getState().turns.length, 1);
  assert.equal(pane.store.getState().threads.length, 1);
  assert.equal(pane.store.getState().draft, "next");
  assert.equal(createBotPaneStore().store.getState().draft, "");
});

test("incoming scheduled replies preserve drafts and ignore duplicate or stale history", () => {
  const pane = createBotPaneStore();
  const first = {
    id: "first",
    workspaceId: "ws",
    botId: "b",
    threadId: "t",
    question: "first",
    createdAt: "2026-12-14T01:00:00Z",
  };
  const reply = {
    ...first,
    id: "reply",
    initiatedBy: "automation",
    answer: "hello",
    createdAt: "2026-12-14T01:02:00Z",
  };
  pane.restore({
    bot: { workspaceId: "ws", id: "b" },
    thread: "t",
    threads: [],
    turns: [first],
    draft: "still typing",
    choice: { selection: "deepseek", pinned: "version" },
  });
  pane.end();
  pane.setAttachments([{ name: "notes" }]);
  pane.mergeHistory([first, reply]);
  pane.mergeHistory([first, reply]);
  pane.mergeHistory([first]);
  pane.mergeHistory([{ ...reply, id: "another", threadId: "other" }]);
  pane.mergeHistory([{ ...reply, id: "another", botId: "other" }]);
  const state = pane.store.getState();
  assert.deepEqual(state.turns, [first, reply]);
  assert.equal(state.draft, "still typing");
  assert.equal(state.choice.selection, "deepseek");
  assert.equal(state.attachments[0].name, "notes");
});
