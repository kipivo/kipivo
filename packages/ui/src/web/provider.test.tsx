import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ApprovalCard, VoidmixProvider } from "./index.js";

test("approval controls follow the provider locale independently for each render", () => {
  function render(locale: string) {
    return renderToStaticMarkup(
      <VoidmixProvider locale={locale}>
        <ApprovalCard title="Review" allowAlways={false} />
      </VoidmixProvider>,
    );
  }

  const zh = render("zh-CN");
  assert.match(zh, />批准</);
  assert.match(zh, />拒绝</);
  const en = render("en");
  assert.match(en, />Approve</);
  assert.match(en, />Deny</);
  assert.doesNotMatch(en, /批准|拒绝/);
});
