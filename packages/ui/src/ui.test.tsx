import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import {
  Avatar,
  Badge,
  EmptyState,
  filterSettingsNavItems,
  KipivoIcon,
  LoadingForm,
  LoadingRows,
  LoadingSpinnerRow,
  SecretField,
  SegmentedControl,
  Select,
  SettingsGroup,
  SettingsItemRow,
  SettingsModal,
  Skeleton,
  Slider,
  Spinner,
  StatusBanner,
  ThemeThumb,
} from "./index.js";

test("StatusBanner uses alert role for errors and status role for non-error tones", () => {
  const errorHtml = renderToStaticMarkup(
    <StatusBanner tone="error">Something went wrong</StatusBanner>,
  );
  expect(errorHtml).toContain('role="alert"');
  expect(errorHtml).toContain("Something went wrong");

  const okHtml = renderToStaticMarkup(<StatusBanner tone="success">Saved</StatusBanner>);
  expect(okHtml).toContain('role="status"');
  expect(okHtml).toContain("Saved");
});

test("Loading helpers render accessible busy regions with skeletons and spinners", () => {
  const rowsHtml = renderToStaticMarkup(<LoadingRows label="Loading sessions" rows={2} />);
  expect(rowsHtml).toContain('role="status"');
  expect(rowsHtml).toContain('aria-busy="true"');
  expect(rowsHtml).toContain('aria-label="Loading sessions"');
  expect(rowsHtml).toContain('data-slot="skeleton"');

  const formHtml = renderToStaticMarkup(<LoadingForm label="Loading preferences" fields={2} />);
  expect(formHtml).toContain('aria-label="Loading preferences"');

  const spinnerRowHtml = renderToStaticMarkup(<LoadingSpinnerRow label="Checking code" />);
  expect(spinnerRowHtml).toContain('data-slot="spinner"');
  expect(spinnerRowHtml).toContain("Checking code");
});

test("re-exported Voidmix primitives render cleanly", () => {
  const html = renderToStaticMarkup(
    <div>
      <KipivoIcon size={24} />
      <Spinner size={14} label="Working" />
      <Skeleton width={40} height={12} />
      <Badge tone="success" dot>
        Verified
      </Badge>
      <EmptyState bare title="Nothing here" text="Connect a device to begin." />
      <SecretField label="API key" value="" onChange={() => {}} />
      <Avatar name="Ada Lovelace" size={32} />
      <Select
        label="Appearance"
        value="dark"
        options={[
          { value: "system", label: "System" },
          { value: "dark", label: "Dark" },
        ]}
      />
      <SegmentedControl
        kind="tabs"
        aria-label="Sections"
        value="profile"
        options={[
          { value: "profile", label: "Profile" },
          { value: "security", label: "Security" },
        ]}
      />
      <Slider label="Font size" min={10} max={24} value={12} onChange={() => {}} />
    </div>,
  );
  expect(html).toContain('data-slot="spinner"');
  expect(html).toContain('data-slot="badge"');
  expect(html).toContain('data-slot="empty-state"');
  expect(html).toContain('data-slot="select"');
  expect(html).toContain('role="tablist"');
  expect(html).toContain('type="range"');
  expect(html).toContain('type="password"');
  expect(html).toContain("Verified");
  expect(html).toContain("Nothing here");
});

test("SettingsGroup and SettingsItemRow render grouped key-value rows", () => {
  expect(typeof SettingsModal).toBe("function");
  const html = renderToStaticMarkup(
    <SettingsGroup title="Details" action={<button type="button">Edit</button>}>
      <SettingsItemRow label="Full name" htmlFor="full-name" description="Visible to teammates">
        <input id="full-name" defaultValue="Ada Lovelace" />
      </SettingsItemRow>
      <SettingsItemRow label="Email">
        <span>ada@example.test</span>
      </SettingsItemRow>
    </SettingsGroup>,
  );
  expect(html).toContain("Details");
  expect(html).toContain('for="full-name"');
  expect(html).toContain("Visible to teammates");
  expect(html).toContain("ada@example.test");
});

test("filterSettingsNavItems matches label, group, and keywords case-insensitively and ThemeThumb renders all modes", () => {
  const items = [
    {
      id: "preferences",
      label: "Preferences",
      group: "Account",
      keywords: ["theme", "主题", "font"],
    },
    {
      id: "security",
      label: "Security",
      group: "Account",
      keywords: ["password", "sessions"],
    },
    {
      id: "connections",
      label: "Connections",
      group: "Devices",
      keywords: ["oauth", "github"],
    },
  ];
  expect(filterSettingsNavItems(items, "   ")).toHaveLength(3);
  expect(filterSettingsNavItems(items, "主题").map((item) => item.id)).toEqual(["preferences"]);
  expect(filterSettingsNavItems(items, "DEVICES").map((item) => item.id)).toEqual(["connections"]);
  expect(filterSettingsNavItems(items, "Secur").map((item) => item.id)).toEqual(["security"]);
  expect(filterSettingsNavItems(items, "nonexistent")).toEqual([]);

  for (const kind of ["system", "light", "dark"] as const) {
    const svg = renderToStaticMarkup(<ThemeThumb kind={kind} />);
    expect(svg).toContain("<svg");
  }
});
