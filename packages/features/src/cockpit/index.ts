export type CockpitTabKind = "chat" | "pty" | "diff" | "checks" | "checkpoints" | "goals";

export interface CockpitTab {
  id: string;
  kind: CockpitTabKind;
  /** Optional custom title. The view localizes built-in tabs by kind. */
  title?: string;
  resourceId: string;
}

export interface CockpitLeafNode {
  type: "leaf";
  id: string;
  tabs: CockpitTab[];
  activeTabId: string | null;
}

export interface CockpitSplitNode {
  type: "split";
  id: string;
  direction: "horizontal" | "vertical";
  ratio: number;
  first: CockpitLayoutNode;
  second: CockpitLayoutNode;
}

export type CockpitLayoutNode = CockpitLeafNode | CockpitSplitNode;

export interface CockpitState {
  root: CockpitLayoutNode;
  focusedPaneId: string;
}

export function createCockpitState(initialTabs: CockpitTab[]): CockpitState {
  const leafId = "pane_root";
  return {
    root: {
      type: "leaf",
      id: leafId,
      tabs: initialTabs,
      activeTabId: initialTabs[0]?.id ?? null,
    },
    focusedPaneId: leafId,
  };
}

export function splitPane(
  state: CockpitState,
  targetPaneId: string,
  direction: "horizontal" | "vertical",
  newPaneId: string,
  newTab: CockpitTab,
): CockpitState {
  const splitNode = (node: CockpitLayoutNode): CockpitLayoutNode => {
    if (node.type === "leaf") {
      if (node.id !== targetPaneId) return node;
      // Preserve existing leaf identity & tabs so live PTY/Chat panes do not unmount
      return {
        type: "split",
        id: `split_${targetPaneId}_${newPaneId}`,
        direction,
        ratio: 0.5,
        first: node,
        second: {
          type: "leaf",
          id: newPaneId,
          tabs: [newTab],
          activeTabId: newTab.id,
        },
      };
    }
    return {
      ...node,
      first: splitNode(node.first),
      second: splitNode(node.second),
    };
  };

  return {
    root: splitNode(state.root),
    focusedPaneId: newPaneId,
  };
}

export function selectTab(state: CockpitState, paneId: string, tabId: string): CockpitState {
  const update = (node: CockpitLayoutNode): CockpitLayoutNode => {
    if (node.type === "leaf") {
      if (node.id !== paneId) return node;
      return { ...node, activeTabId: tabId };
    }
    return { ...node, first: update(node.first), second: update(node.second) };
  };
  return {
    root: update(state.root),
    focusedPaneId: paneId,
  };
}

export function closePane(state: CockpitState, targetPaneId: string): CockpitState {
  if (state.root.type === "leaf") return state;

  const prune = (node: CockpitLayoutNode): CockpitLayoutNode | null => {
    if (node.type === "leaf") {
      return node.id === targetPaneId ? null : node;
    }
    const left = prune(node.first);
    const right = prune(node.second);
    if (!left) return right;
    if (!right) return left;
    return { ...node, first: left, second: right };
  };

  const nextRoot = prune(state.root) ?? state.root;
  const firstLeaf = findFirstLeafId(nextRoot);
  return {
    root: nextRoot,
    focusedPaneId: state.focusedPaneId === targetPaneId ? firstLeaf : state.focusedPaneId,
  };
}

function findFirstLeafId(node: CockpitLayoutNode): string {
  return node.type === "leaf" ? node.id : findFirstLeafId(node.first);
}

function findTabByKind(
  node: CockpitLayoutNode,
  kind: CockpitTabKind,
): { paneId: string; tabId: string } | null {
  if (node.type === "leaf") {
    const match = node.tabs.find((tab) => tab.kind === kind);
    return match ? { paneId: node.id, tabId: match.id } : null;
  }
  return findTabByKind(node.first, kind) ?? findTabByKind(node.second, kind);
}

export function openOrFocusPane(
  state: CockpitState,
  tab: CockpitTab,
  direction: "horizontal" | "vertical" = "horizontal",
): CockpitState {
  const existing = findTabByKind(state.root, tab.kind);
  if (existing) {
    return selectTab(state, existing.paneId, existing.tabId);
  }
  return splitPane(state, state.focusedPaneId, direction, `pane_${tab.kind}_${tab.id}`, tab);
}
