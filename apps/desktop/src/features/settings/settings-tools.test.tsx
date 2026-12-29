import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { State } from "../../bindings.gen.js";
import { en, zh, type Labels } from "../../i18n/index.js";
import { CommandSearchDirs } from "./settings-tools.js";

function renderDirs(t: Labels, dirs: string[], busy = false) {
  const state = {
    settings: {
      locale: "system",
      theme: "system",
      defaultSource: "",
      sendKey: "enter",
      expandTools: false,
      terminalShell: "",
      terminalFontSize: 12,
      customInstructions: "",
      commandSearchDirs: dirs,
      updatedAt: 0,
    },
  } as State;
  return renderToStaticMarkup(
    <CommandSearchDirs
      app={{
        t,
        state,
        busy,
        localePref: "system",
        theme: "system",
        saveSettings: async () => true,
        tools: async () => true,
      }}
      onUpdated={() => {}}
    />,
  );
}

describe("CommandSearchDirs", () => {
  it("renders empty hint and browse action in both locales", () => {
    for (const t of [en, zh]) {
      const markup = renderDirs(t, []);
      expect(markup).toContain(t.commandSearchDirs);
      expect(markup).toContain(t.commandSearchDirsEmpty);
      expect(markup).toContain('data-test="pick-command-dir"');
      expect(markup).not.toContain('data-test="command-dir-list"');
    }
  });

  it("renders configured folders and enforces the 16-folder cap", () => {
    const populated = renderDirs(en, ["/opt/tools/bin", "/Users/ada/bin"]);
    expect(populated).toContain('data-test="command-dir-list"');
    expect(populated).toContain("/opt/tools/bin");
    expect(populated).toContain("/Users/ada/bin");
    expect(populated).not.toContain(en.commandSearchDirsLimit);

    const full = Array.from({ length: 16 }, (_, i) => `/opt/tools-${i}/bin`);
    const capped = renderDirs(zh, full);
    expect(capped).toContain(zh.commandSearchDirsLimit);
    expect(capped).toContain('data-test="pick-command-dir" disabled=""');
  });
});
