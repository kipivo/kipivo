import type { BotQuestion } from "@kipivo/protocol/domain";

type Outgoing = Omit<BotQuestion, "requestId">;
type Attempt = {
  fingerprint: string;
  requestId: string;
  contextDigest?: string;
  stale?: boolean;
};

// Hash only the caller's inputs. The server independently verifies the reviewed
// context, including changes to files, history and provider configuration.
async function fingerprint(question: Outgoing) {
  const body = JSON.stringify([
    question.workspaceId,
    question.botId,
    question.threadId,
    question.question.trim(),
    question.uiLocale,
    question.search,
    !!question.smartSearch,
    question.projectIds?.slice().sort(),
    !!question.autoRoute,
    question.modelProfile,
    question.modelRevision,
    question.fallback,
    question.attachments,
  ]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function restore(store: Storage | undefined, key: string): Attempt | undefined {
  try {
    const saved = JSON.parse(store?.getItem(key) ?? "null");
    if (
      typeof saved?.requestId === "string" &&
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(saved.requestId) &&
      typeof saved.fingerprint === "string" &&
      /^[0-9a-f]{64}$/i.test(saved.fingerprint) &&
      (saved.contextDigest === undefined ||
        (typeof saved.contextDigest === "string" && /^[0-9a-f]{64}$/i.test(saved.contextDigest)))
    )
      return saved;
  } catch {
    // Storage is optional in a private WebView.
  }
}

// One unresolved attempt per account, Bot and conversation. Only identifiers
// and hashes survive a reload in this window, never a second copy of the input.
export function createBotDelivery(store?: Storage) {
  const active = new Map<string, Attempt>();
  function save(key: string, attempt?: Attempt) {
    if (attempt) active.set(key, attempt);
    else active.delete(key);
    try {
      if (attempt) store?.setItem(key, JSON.stringify(attempt));
      else store?.removeItem(key);
    } catch {
      // Keep in-memory retries working when storage is unavailable.
    }
  }

  return {
    async prepare(key: string, input: Outgoing): Promise<BotQuestion | undefined> {
      const hash = await fingerprint(input);
      const previous = active.get(key) ?? restore(store, key);
      const same = previous?.fingerprint === hash;
      if (previous?.contextDigest && !input.contextDigest && (!same || previous.stale)) return;
      const contextDigest = input.contextDigest ?? (same ? previous?.contextDigest : undefined);
      const requestId =
        same && previous.contextDigest === contextDigest ? previous.requestId : crypto.randomUUID();
      save(key, { fingerprint: hash, requestId, contextDigest });
      return { ...input, requestId, contextDigest };
    },
    stale(key: string, requestId: string) {
      const previous = active.get(key);
      if (previous?.requestId === requestId) save(key, { ...previous, stale: true });
    },
    clear(key: string, requestId?: string) {
      if (!requestId || active.get(key)?.requestId === requestId) save(key);
    },
  };
}
