# Translating Kipivo

Edit the corresponding files in [English](./en/) and [Simplified Chinese](./zh-CN/) together. Keep the same keys in both languages. Choose the file by where the user sees the message.

| Catalog                           | Content                                                         | Consumers                                           |
| --------------------------------- | --------------------------------------------------------------- | --------------------------------------------------- |
| [common.json](./en/common.json)   | Short, static labels with the same meaning wherever they appear | Web, desktop and native adapters                    |
| [web.json](./en/web.json)         | Website, account pages and console                              | [Web translator](../packages/i18n/src/catalog.ts)   |
| [desktop.json](./en/desktop.json) | Workbench, settings, file views and task editor                 | [Desktop labels](../apps/desktop/src/i18n/index.ts) |
| [native.json](./en/native.json)   | Approval dialogs, tray and schedule summaries                   | [Go catalog](../internal/i18n/catalog.go)           |

Share a label only when the meaning matches in every locale. For example, **Cancel** is shared. **Sign out of desktop** and **Sign out** describe different actions. The shared catalog is a flat dictionary of strings. Web translations access it through `t("common.cancel")`. Desktop and Go select shared labels explicitly. Keep the top-level `common` key free in the web catalog.

## Preserve formatting

- Use ICU named arguments for web messages and formatted desktop messages. Keep each sentence together. For quantities, choose plural categories appropriate to the language. Keep explicit values such as `=0` in both translations.
- Task templates use literal tokens. The task editor fills in `$ARGUMENTS`. The scheduler expands `{{project}}` and `{{date}}` at run time. Keep the spelling and braces intact.
- Go formats the native labels. Match the [Go fields](../internal/i18n/labels.go) and preserve ordered `%s`, `%d` and `{extra}` placeholders. Native code chooses the approval action and supplies its details.

## Verify a change

Run `bun run check` for the workspace. The [catalog tests](../scripts/architecture-checks/locales.test.ts) check file and key parity, duplicate keys, empty labels and unreferenced UI keys. The UI tests check ICU parameters and formatting. Run `CGO_ENABLED=0 go test ./internal/i18n` for embedded labels and approval details. Use `bun run check:all` on macOS or Windows before handing off changes.

After editing English web or shared text, run `bun run --filter @kipivo/i18n typecheck` to refresh local type declarations. Generated `*.d.json.ts` files stay out of Git.

## Add a language

Add the four files together, then register the language and its fallback in the [web](../skills/kipivo-web/references/i18n.md) and [desktop](../skills/kipivo-desktop/references/i18n.md) adapters. Update the [supported settings](../crates/core/src/storage.rs), preference validators, catalog tests, [Docker inputs](../docker/Dockerfile.web) and first-render tests. Verify a fresh session and a saved choice on each surface.
