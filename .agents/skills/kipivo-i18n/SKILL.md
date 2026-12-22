---
name: kipivo-i18n
description: Add or debug Kipivo web and desktop translations, typed Voidmix Intl catalogs, language preferences, and locale selection during server rendering.
---

# Kipivo localization

## Change a message

- Edit the JSON files in [English](../../../packages/i18n/src/messages/en) and [Simplified Chinese](../../../packages/i18n/src/messages/zh-CN) together. Store messages as strings in nested objects.
- Web pages use `common.json` through `useTranslations("common")` from `@kipivo/i18n/web`. The desktop chat uses `app.json` through `useTranslations("app")` from `@kipivo/i18n/desktop`. Keep language and appearance labels in `shared.json`. Import locale settings from `@kipivo/i18n`.
- For native confirmations and the settings window title, edit both [Tauri catalogs](../../../apps/desktop/src-tauri/locales). `rust-i18n` embeds them at compile time. Select the language per command through [DialogLocale](../../../apps/desktop/src-tauri/src/locale.rs). Keep warnings, button labels and the actual path under native control.
- A fresh install and `pnpm typecheck` generate English `*.d.json.ts` declarations for ICU argument inference. Run `pnpm --filter @kipivo/i18n generate` to refresh editor types after changing an English key or placeholder. Leave generated files out of Git.
- Keep a complete phrase in one translation so the order of named placeholders can change between languages. Match placeholder names, formatting types, and rich text tags across locales. Include accessible labels, validation feedback, and empty states when changing a control.
- Return stable error codes from native commands. Store codes while a conversation is active so switching languages can translate an existing error. Map unknown failures to a generic localized message without exposing paths or diagnostics.
- Resolve translations in the app and pass labels and change callbacks to shared components. Keep user messages, model replies, and filenames intact.

## Add a language

1. Add its language tag to [index.ts](../../../packages/i18n/src/index.ts). Create a matching folder under `messages` with `shared.json`, `common.json`, and `app.json`. Write `languageName` in the language itself.
2. Register each catalog in [catalog.ts](../../../packages/i18n/src/catalog.ts), [web.ts](../../../packages/i18n/src/web.ts), and [desktop.ts](../../../packages/i18n/src/desktop.ts), respectively. Use static imports with `with { type: "json" }` and validate translations with `defineLocale<typeof en>()`. Keep web and desktop imports separate.
3. Add a matching native JSON catalog, extend `DialogLocale` and its test, and update the [IPC examples](../../../apps/desktop/contracts/ipc.json). Run `pnpm --filter desktop generate` and `pnpm check:desktop`.
4. Add the new language to the [first-render test](../../../packages/i18n/src/react.test.ts). Run `pnpm --filter @kipivo/i18n typecheck`, `pnpm --filter @kipivo/i18n test`, and `pnpm test:e2e`.

## Trace the selected language

- For a web reload, inspect the request locale, rendered `lang` attribute, and first hydrated view together. Read the request through `@kipivo/i18n/server` in a web `*.server.ts` module. Keep each request's choice isolated. The [web provider](../../../packages/i18n/src/web.ts) enables `reconcileCookie` to catch changes after hydration or a history restore. Only a local choice may publish a cross-tab change.
- For desktop, check the [device preference](../../../apps/desktop/src/lib/agent/preferences.ts) and the fallback when storage is empty or unavailable. Verify that switching language updates the native settings title and the next confirmation with the development server stopped in a packaged build.
- Run `pnpm --filter @kipivo/i18n test` and test the affected screen in both languages. Check the initial render, a language change, a reload, and long labels in a narrow window.
