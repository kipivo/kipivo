import { Directory, File, Paths } from "expo-file-system";

const root = () => new Directory(Paths.document, "kipivo-offline");
const maxEvidence = 2_200_000;
const safeSegment = /^[A-Za-z0-9_-]{1,128}$/;

export function scopeFor(accountId: string, workspaceId?: string) {
  if (!safeSegment.test(accountId) || (workspaceId && !safeSegment.test(workspaceId)))
    throw new Error("Invalid offline storage scope");
  return workspaceId
    ? new Directory(root(), accountId, workspaceId)
    : new Directory(root(), accountId);
}

export function read<T>(dir: Directory, name: string): T | undefined {
  try {
    const file = new File(dir, name);
    return file.exists && file.size <= maxEvidence ? (JSON.parse(file.textSync()) as T) : undefined;
  } catch {
    return;
  }
}

export function write(dir: Directory, name: string, value: unknown) {
  const encoded = JSON.stringify(value);
  if (encoded.length > maxEvidence) return false;
  const temp = new File(dir, name + ".tmp");
  try {
    dir.create({ idempotent: true, intermediates: true });
    temp.writeSync(encoded);
    temp.moveSync(new File(dir, name), { overwrite: true });
    return true;
  } catch {
    try {
      if (temp.exists) temp.delete();
    } catch {
      /* Best effort cleanup. */
    }
    return false;
  }
}

export function clearOfflineData() {
  const dir = root();
  try {
    if (dir.exists) dir.delete();
  } catch {
    // A cache deletion failure must not prevent clearing the SecureStore credential.
  }
}

export function readSessionCache(accountId: string) {
  try {
    return read<unknown>(scopeFor(accountId), "workspaces.json");
  } catch {
    return;
  }
}

export function writeSessionCache(accountId: string, workspaces: unknown) {
  try {
    write(scopeFor(accountId), "workspaces.json", workspaces);
  } catch {
    // Best-effort offline cache; never crash the active session.
  }
}
