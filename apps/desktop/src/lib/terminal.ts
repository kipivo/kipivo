import { commands, type Size } from "./terminal.bindings.gen.ts";

export const terminal = {
  open: (size: Size) => commands.openTerminal(size),
  read: (id: number) => commands.readTerminal(id),
  write: (id: number, data: number[]) => commands.writeTerminal(id, data),
  resize: (id: number, size: Size) => commands.resizeTerminal(id, size),
  close: (id: number) => commands.closeTerminal(id),
};

type Screen = {
  render: (bytes: Uint8Array) => Promise<void>;
  ended: (reason?: unknown) => void;
};

const encoder = new TextEncoder();
const chunkSize = 16 * 1024;

export function connectTerminal(size: Size, screen: Screen, host = terminal) {
  let disposed = false;
  // A Strict Mode effect can be unmounted before even the first IPC call.
  const opening = Promise.resolve().then(() => (disposed ? undefined : host.open(size)));

  function dispose() {
    if (disposed) return;
    disposed = true;
    // Closing also interrupts pending reads and writes. Don't wait for either.
    void opening.then((id) => (id === undefined ? false : host.close(id))).catch(() => {});
  }

  function end(reason?: unknown) {
    if (disposed) return;
    dispose();
    screen.ended(reason);
  }

  async function read() {
    const id = await opening;
    if (id === undefined) return;
    while (!disposed) {
      const data = await host.read(id);
      if (disposed) return;
      if (!data.length) return end();
      // xterm's decoder preserves incomplete UTF-8 across PTY reads.
      await screen.render(Uint8Array.from(data));
    }
  }
  void read().catch(end);

  // Input order matters, including pastes spanning multiple native writes.
  let pending = Promise.resolve();
  function enqueue(run: (id: number) => Promise<unknown>) {
    pending = pending
      .then(async () => {
        const id = await opening;
        if (!disposed && id !== undefined) await run(id);
      })
      .catch(end);
  }

  function send(bytes: Uint8Array) {
    enqueue(async (id) => {
      for (let i = 0; !disposed && i < bytes.length; i += chunkSize) {
        await host.write(id, Array.from(bytes.subarray(i, i + chunkSize)));
      }
    });
  }

  return {
    write: (text: string) => send(encoder.encode(text)),
    binary: (bytes: string) => send(Uint8Array.from(bytes, (byte) => byte.charCodeAt(0))),
    // xterm also includes internal change flags on its resize event.
    resize: ({ cols, rows }: Size) => enqueue((id) => host.resize(id, { cols, rows })),
    dispose,
  };
}
