export type ConversationMode = "@" | "#";

const fullID = /^conv_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const address = /^(?:@|#?conv_)/;

export function isConversationID(id: string) {
  return fullID.test(id);
}

export function isAddressed(draft: string) {
  return address.test(draft.trimStart());
}

export interface ConversationAddress {
  id: string;
  mode: ConversationMode | null;
  start: number;
  end: number;
  task: string;
  hasOtherQuote: boolean;
}

// Match the Go address grammar. A conversation ID inside a paragraph or code
// sample is ordinary text and must never trigger a background history lookup.
export function conversationAddress(draft: string): ConversationAddress | null {
  if (!isAddressed(draft)) return null;
  let selected: ConversationAddress | null = null;
  let quotes = 0;
  let task = "";
  for (const token of draft.matchAll(/\S+/g)) {
    const value = token[0];
    if (!address.test(value)) {
      task = draft.slice(token.index);
      break;
    }
    const mode = value[0] === "@" || value[0] === "#" ? value[0] : null;
    const id = mode ? value.slice(1) : value;
    if (mode === "#") quotes++;
    if (!isConversationID(id)) continue;
    // Prefer a bare ID waiting for a decision, otherwise show the last one.
    if (!selected || selected.mode !== null) {
      selected = {
        id,
        mode,
        start: token.index,
        end: token.index + value.length,
        task,
        hasOtherQuote: false,
      };
    }
  }
  if (!selected) return null;
  return { ...selected, task, hasOtherQuote: quotes > (selected.mode === "#" ? 1 : 0) };
}

export function setConversationMode(
  draft: string,
  target: ConversationAddress,
  mode: ConversationMode | null,
) {
  const before = draft.slice(0, target.start);
  const after = draft.slice(target.end);
  if (!mode) return before + after.trimStart();
  return before + mode + target.id + (after || " ");
}

// For a single ID pasted into an existing question, keep the question and
// any other leading addresses. Multi-line clipboard text follows normal paste.
export function pasteConversationID(draft: string, start: number, end: number, clipboard: string) {
  const value = clipboard.trim();
  if (!isConversationID(value.replace(/^[@#]/, ""))) return null;
  const left = draft.slice(0, start);
  const right = draft.slice(end);
  const prefix = left.match(/(?:^|\s)([@#])$/)?.[1];
  const token = prefix && isConversationID(value) ? prefix + value : value;
  const before = prefix ? left.slice(0, -1) : left;
  if (/^\s*(?:(?:@\S+|#?conv_\S+)\s+)*$/.test(before)) {
    return before + token + " " + right.trimStart();
  }
  return token + " " + (before + right).trimStart();
}

const negated =
  /不要|无需|禁止|[别不](?:再)?(?:发|转发|追问|继续|引用|总结)|\b(?:do not|don['’]t|never)\b/i;
const quoteHint = /参考|引用|总结|概括|提取要点|根据这段|\b(?:summari[sz]e|refer to)\b/i;
const sendHint =
  /发给|发送到|发到|转发|继续对话|接着聊|追问|\b(?:send to|forward to|continue (?:the |this |that )?(?:conversation|chat))\b/i;

// Hints never choose an operation or modify the task.
export function suggestConversationMode(task: string): ConversationMode | null {
  if (negated.test(task)) return null;
  const quote = quoteHint.test(task);
  const send = sendHint.test(task);
  return quote === send ? null : quote ? "#" : "@";
}

// Negation and conflicting instructions are a local decision to ask the user.
// Only otherwise unrecognized wording is eligible for a remote suggestion.
export function modelIntentTask(address: ConversationAddress) {
  const task = address.task.trim();
  if (
    address.mode ||
    address.hasOtherQuote ||
    !task ||
    task.includes("conv_") ||
    negated.test(task) ||
    quoteHint.test(task) ||
    sendHint.test(task) ||
    task.length > 1024 ||
    Array.from(task).length > 512
  )
    return null;
  return task;
}
