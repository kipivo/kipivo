import { expect, test } from "vitest";
import { namingIssue } from "./check-file-names";

test("checks source directory and file names by role", () => {
  for (const path of [
    "apps/desktop/src/features/chat/tool-timeline.ts",
    "apps/desktop/src/features/chat/__tests__/conversation-state.test.ts",
    "apps/desktop/src/layouts/app/app-layout.tsx",
    "apps/desktop/src/hooks/useTheme.ts",
    "apps/desktop/src/hooks/__tests__/useTheme.test.ts",
    "internal/account/sync_queue_test.go",
    "apps/cli/main_test.go",
    "apps/api/vite.config.ts",
    "packages/ui/src/index.tsx",
    "packages/ui/src/theme-picker.module.css",
    "e2e/desktop.spec.ts",
    "tools/check-file-names.ts",
  ]) {
    expect(namingIssue(path), path).toBeUndefined();
  }
  for (const path of [
    "apps/desktop/src/features/chat/toolTimeline.ts",
    "apps/desktop/src/features/chat/__tests__/conversationState.test.ts",
    "apps/desktop/src/layouts/app/AppLayout.tsx",
    "apps/desktop/src/modelSettings/index.ts",
    "internal/account/sync-queue.go",
    "packages/ui/src/ThemePicker.css",
    "tools/check_file_names.ts",
  ]) {
    expect(namingIssue(path), path).toBeTruthy();
  }
});

test("requires kebab-case for React component files and their tests", () => {
  for (const [valid, invalid] of [
    ["auth-view.tsx", "AuthView.tsx"],
    ["session-gate.tsx", "sessionGate.tsx"],
    ["theme-picker.jsx", "ThemePicker.jsx"],
    ["__tests__/auth-view.test.tsx", "__tests__/AuthView.test.tsx"],
    ["__tests__/theme-picker.spec.ts", "__tests__/ThemePicker.spec.ts"],
  ] as const) {
    expect(namingIssue(`packages/ui/src/${valid}`), valid).toBeUndefined();
    expect(namingIssue(`packages/ui/src/${invalid}`), invalid).toMatch(/kebab-case/);
  }
});

test("preserves framework paths, generated files and third-party skills", () => {
  for (const path of [
    "apps/desktop/src/router.tsx",
    "apps/desktop/src/routes/(app)/_layout/route.tsx",
    "apps/desktop/src/routes/__root.tsx",
    "apps/desktop/src/routeTree.gen.ts",
    "packages/db/drizzle/20261215060142_preference-tombstone/schema.ts",
    ".agents/skills/third-party/exampleFile.ts",
  ]) {
    expect(namingIssue(path), path).toBeUndefined();
  }
});
