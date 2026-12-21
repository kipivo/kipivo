import type { AgentStep, StepKind, StepStatus } from "@kipivo/client/agent";
import { isRecord } from "./records.ts";
import type { Receive } from "./session.ts";

const privateName =
  /^(?:\.|node_modules$|id_(?:rsa|ed25519)|(?:credentials?|secrets?|tokens?|auth)(?:\.|$))|\.(?:pem|p12|pfx|key|kdbx)$/i;

// A provider may put an arbitrary string in a path field. Only use short project-relative
// names for display. Never use these names to open a file or pass them to a shell.
export function displayFile(value: unknown) {
  if (typeof value !== "string" || !value || value.length > 240) return;
  const parts = value.replaceAll("\\", "/").replace(/^\.\//, "").split("/");
  if (
    parts.some(
      (p) => privateName.test(p) || !/^[\p{L}\p{N}_ @()+,.[\]-]+$/u.test(p) || p.trim() !== p,
    )
  )
    return;
  return parts.join("/");
}

function commandKind(value: unknown): StepKind {
  if (typeof value !== "string" || value.length > 2048) return "command";
  // Recognize a single simple command only. A pipeline or a conditional can hide a
  // failed test behind a successful exit. Do not show the command or its arguments.
  const simple = value.trim().replace(/^(?:\/[a-z]+)*\/?(?:ba|z)?sh -lc '([^']+)'$/, "$1");
  if (/[;&|<>\x60$\\\r\n]/.test(simple)) return "command";
  if (/^(?:rg|grep|git grep|find|fd)\s/.test(simple)) return "search";
  if (/^(?:cat|head|tail|less|wc)\s/.test(simple)) return "read";
  if (/^(?:ls|tree)(?:\s|$)/.test(simple)) return "list";
  if (
    /^(?:(?:npm|pnpm|yarn|bun) (?:run )?(?:test|check|typecheck|lint)|cargo (?:test|check|clippy)|go test|pytest|vitest(?: run)?|node --test)(?:\s|$)/.test(
      simple,
    )
  )
    return "check";
  return "command";
}

type Info = { kind: StepKind; file?: string };
export function activity(receive: Receive) {
  const calls = new Map<string, AgentStep>();
  function update(key: unknown, status: StepStatus, info?: Info) {
    if (typeof key !== "string" || !key || key.length > 256) {
      if (status === "running" && info) receive({ type: "working" });
      return;
    }
    const prior = calls.get(key);
    if (!prior && (!info || calls.size >= 512)) return;
    if (prior && prior.status !== "running") return;
    const step: AgentStep = {
      ...info,
      ...prior,
      id: prior?.id ?? calls.size + 1,
      kind: prior?.kind ?? info!.kind,
      status,
    };
    calls.set(key, step);
    receive({ type: "step", step });
  }
  function file(kind: StepKind, raw: unknown): Info {
    const file = displayFile(raw);
    return file ? { kind, file } : { kind };
  }
  function codex(item: Record<string, unknown>, complete: boolean) {
    const status = !complete
      ? "running"
      : item.status === "declined" || item.status === "denied"
        ? "denied"
        : item.status === "failed" || (typeof item.exit_code === "number" && item.exit_code !== 0)
          ? "failed"
          : item.exit_code === 0 ||
              (item.status === "completed" && item.type !== "command_execution")
            ? "succeeded"
            : "unknown";
    switch (item.type) {
      case "command_execution":
        return update(item.id, status, { kind: commandKind(item.command) });
      case "file_change":
        if (Array.isArray(item.changes) && item.changes.length && typeof item.id === "string") {
          item.changes.slice(0, 100).forEach((change, index) => {
            if (isRecord(change)) update(item.id + "#" + index, status, file("edit", change.path));
          });
        }
        break;
      case "mcp_tool_call":
      case "web_search":
        return update(item.id, status, { kind: item.type === "web_search" ? "search" : "tool" });
    }
  }
  function tool(record: Record<string, unknown>) {
    const { toolCallId, toolName, args, isError } = record;
    if (record.type === "tool_execution_end") {
      update(toolCallId, isError === true ? "failed" : isError === false ? "succeeded" : "unknown");
      return;
    }
    const fields = isRecord(args) ? args : {};
    let info: Info;
    switch (toolName) {
      case "read":
        info = file("read", fields.path);
        break;
      case "edit":
      case "write":
      case "project_write":
      case "project_edit":
        info = file("edit", fields.path);
        break;
      case "list":
      case "ls":
        info = { kind: "list" };
        break;
      case "find":
      case "grep":
      case "search":
        info = { kind: "search" };
        break;
      case "bash":
        info = { kind: commandKind(fields.command) };
        break;
      default:
        info = { kind: "tool" };
    }
    update(toolCallId, "running", info);
  }
  function acp(event: Record<string, unknown>) {
    const { toolCallId, kind, status } = event;
    if (event.sessionUpdate === "permission_denied")
      return update(toolCallId, "denied", { kind: "tool" });
    const state = status === "completed" ? "succeeded" : status === "failed" ? "failed" : "running";
    if (event.sessionUpdate === "tool_call_update") return update(toolCallId, state);
    if (!kind) return receive({ type: "working" });
    update(toolCallId, state, {
      kind:
        kind === "read" || kind === "search" || kind === "edit"
          ? kind
          : kind === "execute"
            ? "command"
            : kind === "move" || kind === "delete"
              ? "edit"
              : "tool",
    });
  }
  return { codex, tool, acp, update };
}
