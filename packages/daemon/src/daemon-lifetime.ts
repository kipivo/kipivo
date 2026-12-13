type Dispose = (reason: string) => void | Promise<void>;

// Startup failures and normal shutdown unwind the same resources. The host
// lease is registered first so no replacement can open a half-closed database.
export class DaemonLifetime {
  readonly #resources: Dispose[] = [];
  #closing?: Promise<void>;
  get stopped() {
    return !!this.#closing;
  }
  defer(dispose: Dispose) {
    if (this.stopped) throw new Error("Daemon is closing");
    this.#resources.push(dispose);
  }
  readonly stop = (reason = "explicit stop"): Promise<void> =>
    (this.#closing ??= Promise.resolve().then(async () => {
      const errors: unknown[] = [];
      for (const dispose of this.#resources.reverse()) {
        try {
          await dispose(reason);
        } catch (error) {
          errors.push(error);
        }
      }
      this.#resources.length = 0;
      if (errors.length) throw new AggregateError(errors, "Daemon shutdown failed");
    }));
}
