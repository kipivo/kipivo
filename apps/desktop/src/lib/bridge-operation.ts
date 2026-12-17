// MyGo models the Go fallback for unknown JSON members as an index signature.
// Only keys with a generated result are callable. Keep null for clearing an
// answer overlay, but require explicit values for drafts, plans and decisions.
type Payload<K, T> = keyof T extends never
  ? Record<string, never>
  : K extends "answer.edit"
    ? T
    : { [P in keyof T as string extends P ? never : P]: Exclude<T[P], null> };

type Send<Input, Output> = (input: Input) => Promise<Output>;

export function bridgeOperation<Input, Output extends object>(
  send: Send<Input, Output> & { with?(options: { signal: AbortSignal }): Send<Input, Output> },
) {
  return async <K extends keyof Input & keyof Output & string>(
    key: K,
    payload: Payload<K, NonNullable<Input[NoInfer<K>]>>,
    signal?: AbortSignal,
  ): Promise<NonNullable<Output[K]>> => {
    signal?.throwIfAborted();
    const call = signal && send.with ? send.with({ signal }) : send;
    // TypeScript widens computed object keys to string.
    const result = await call({ [key]: payload } as Input);
    const value = result?.[key];
    if (value == null || Object.keys(result).length !== 1)
      throw new Error("Invalid bridge response");
    return value;
  };
}
