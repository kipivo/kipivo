import { CopyTextButton } from "@kipivo/diff/copy-text-button";
import { LocaleProvider } from "@kipivo/i18n";
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { HostProvider, type HostCapabilities } from "./host";

test("passes the host clipboard capability to shared rendering components", () => {
  function render(capabilities: HostCapabilities) {
    return renderToStaticMarkup(
      <LocaleProvider initialLocale="en">
        <HostProvider capabilities={capabilities}>
          <CopyTextButton text="run output" label="Copy output" />
        </HostProvider>
      </LocaleProvider>,
    );
  }

  expect(render({ copyText() {} })).toContain("Copy output");
  expect(render({})).toBe("");
});
