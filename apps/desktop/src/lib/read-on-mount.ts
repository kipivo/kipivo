// Start a one-shot bridge read only if the effect survives the current turn.
// Strict Mode can discard an initial mount before a native call can be cancelled.
export function readOnMount<T>(
  read: (signal: AbortSignal) => Promise<T>,
  accept: (value: T) => void,
  failed?: (error: unknown) => void,
) {
  const controller = new AbortController();
  const { signal } = controller;
  queueMicrotask(async () => {
    if (signal.aborted) return;
    let value: T;
    try {
      value = await read(signal);
    } catch (error) {
      if (!signal.aborted) failed?.(error);
      return;
    }
    if (!signal.aborted) accept(value);
  });
  return () => controller.abort();
}
