import { fail } from "./errors.js";
import { piEfforts, piLevel, type ModelSelection } from "./models.js";
import { isRecord } from "./records.js";

type Level = ReturnType<typeof piLevel>;
type Model = { provider: string; id: string };
export type PiSetting =
  | { type: "set_model"; provider: string; modelId: string }
  | { type: "get_state" }
  | { type: "set_thinking_level"; level: Level };

function matches(data: unknown, model: Model) {
  return isRecord(data) && data.provider === model.provider && data.id === model.id;
}

function readLevel(data: unknown, model: Model) {
  if (!isRecord(data) || !matches(data.model, model)) fail("PI_FAILED");
  return piEfforts.map(piLevel).find((level) => level === data.thinkingLevel);
}

// One settings tracker per Pi process. Each yield waits for a matching RPC
// acknowledgement. Stopping a turn can therefore never release a queued prompt.
export function piSettings() {
  let selected: Model | undefined;
  let original: Level | undefined;
  let applied: Level | undefined;

  function* apply(model: Model, level: Level): Generator<PiSetting, boolean, unknown> {
    yield { type: "set_thinking_level", level };
    // Pi silently clamps unsupported levels. A successful set alone is insufficient.
    applied = undefined;
    applied = readLevel(yield { type: "get_state" }, model);
    return applied === level;
  }

  return function* prepare(
    selection?: ModelSelection,
  ): Generator<PiSetting, "PI_EFFORT_FAILED" | void, unknown> {
    const model = selection?.model;
    const effort = selection?.effort;
    const requested = piEfforts.find((level) => level === effort);
    if (effort && (!requested || !model?.id || !model.levels.includes(requested)))
      return "PI_EFFORT_FAILED";

    const switching = model?.id && !matches(selected, model);
    // Pi can inherit the last level on a model switch. Restore the previous
    // model's configured level first, including when returning to Default.
    if (selected && original && applied !== original && (switching || !requested)) {
      if (!(yield* apply(selected, original))) return "PI_EFFORT_FAILED";
    }
    if (switching) {
      const data = yield { type: "set_model", provider: model.provider, modelId: model.id };
      if (data !== undefined && !matches(data, model)) fail("PI_FAILED");
      selected = model;
      original = applied = undefined;
    }
    if (!requested || !selected) return;
    if (!original) {
      original = applied = readLevel(yield { type: "get_state" }, selected);
      if (!original) return "PI_EFFORT_FAILED";
    }
    const level = piLevel(requested);
    if (applied !== level && !(yield* apply(selected, level))) return "PI_EFFORT_FAILED";
  };
}
