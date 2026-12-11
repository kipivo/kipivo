export class FakeClock {
  #nowMs: number;

  constructor(initialIso = "2026-12-11T08:00:00.000Z") {
    this.#nowMs = Date.parse(initialIso);
    if (Number.isNaN(this.#nowMs)) {
      throw new Error(`Invalid initial timestamp: ${initialIso}`);
    }
  }

  nowMs(): number {
    return this.#nowMs;
  }

  nowIso(): string {
    return new Date(this.#nowMs).toISOString();
  }

  advanceMs(deltaMs: number): void {
    if (deltaMs < 0) {
      throw new Error("FakeClock cannot move backwards");
    }
    this.#nowMs += deltaMs;
  }
}

export class FakeIdGenerator {
  #counters = new Map<string, number>();

  next(prefix: string): string {
    const nextValue = (this.#counters.get(prefix) ?? 0) + 1;
    this.#counters.set(prefix, nextValue);
    return `${prefix}_${String(nextValue).padStart(4, "0")}`;
  }
}
