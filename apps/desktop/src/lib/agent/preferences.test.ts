import { expect, test, vi } from "vitest";
import { defaultModel, modelKey } from "./models.js";
import { createPreferenceStore } from "./preferences.js";

test("createPreferenceStore isolates state per instance and serializes model reads behind writes", async () => {
  const pending = Promise.withResolvers<{ selection: null }>();
  const devicePreferences = vi.fn(async () => ({
    locale: "en" as const,
    theme: "dark",
    favorites: [modelKey({ ...defaultModel("codex"), id: "gpt-5" })],
  }));
  const modelPreference = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({
      selection: {
        model: modelKey({ ...defaultModel("codex"), id: "gpt-5" }),
        effort: "high",
        fast: true,
      },
    });

  const store = createPreferenceStore({ devicePreferences, modelPreference });
  const initial = await store.initialize();
  expect(initial.database).toBe(true);
  expect(store.status.failed()).toBe(false);
  expect([...store.loadFavorites()]).toEqual([modelKey({ ...defaultModel("codex"), id: "gpt-5" })]);

  const model = { ...defaultModel("codex"), id: "gpt-5" };
  store.saveModel("guest", { model, effort: "high", fast: true });
  const loaded = store.loadModel("guest");
  await vi.waitFor(() => expect(modelPreference).toHaveBeenCalledTimes(1));
  pending.resolve({ selection: null });
  expect(await loaded).toEqual({
    model: modelKey(model),
    effort: "high",
    fast: true,
  });
  expect(modelPreference).toHaveBeenCalledTimes(2);
});
