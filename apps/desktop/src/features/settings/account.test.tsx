import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { en, zh } from "../../i18n/index.js";
import { AccountNotice } from "../onboarding/identity.js";
import { LocalTransfers } from "./account.js";

describe("local profile transfers", () => {
  function render(status: string, hasLocalHistory: boolean, hasLocalTasks: boolean) {
    return renderToStaticMarkup(
      <LocalTransfers
        viewer={{ status, hasLocalHistory, hasLocalTasks }}
        t={en}
        busy={false}
        account={async () => true}
      />,
    );
  }

  it("only offers the eligible data to a verified account", () => {
    expect(render("local", true, true)).toBe("");
    expect(render("offline", true, true)).toBe("");
    expect(render("signedIn", false, false)).toBe("");
    const history = render("signedIn", true, false);
    expect(history).toContain("import-history");
    expect(history).toContain(en.copyLocalHistoryHint);
    expect(history).not.toContain("move-tasks");
    const tasks = render("signedIn", false, true);
    expect(tasks).toContain("move-tasks");
    expect(tasks).toContain(en.moveLocalTasksHint);
    expect(tasks).not.toContain("import-history");
  });

  it("keeps both actions disabled while waiting for the host", () => {
    const markup = renderToStaticMarkup(
      <LocalTransfers
        viewer={{ status: "signedIn", hasLocalHistory: true, hasLocalTasks: true }}
        t={zh}
        busy
        account={async () => true}
      />,
    );
    expect(markup).toContain(zh.copyLocalHistoryHint);
    expect(markup).toContain(zh.moveLocalTasksHint);
    expect(markup.match(/<button[^>]*disabled/g)).toHaveLength(2);
  });

  it("shows the import error instead of a previous success", () => {
    for (const t of [en, zh]) {
      for (const failure of [t.errors.HISTORY_PRIVATE_CHATS, t.errors.HISTORY_CHANGED]) {
        const markup = renderToStaticMarkup(
          <AccountNotice t={t} note="tasksMoved" failure={failure} />,
        );
        expect(markup).toContain('role="alert"');
        expect(markup).toContain(failure);
        expect(markup).not.toContain(t.accountStatus.tasksMoved);
      }
      const done = renderToStaticMarkup(<AccountNotice t={t} note="historyImported" />);
      expect(done).toContain(t.accountStatus.historyImported);
    }
  });
});
