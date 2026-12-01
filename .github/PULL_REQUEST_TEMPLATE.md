## Summary

- What changed and why?

## Verification

- [ ] `bun run check` passes locally
- [ ] `bunx turbo run typecheck build` passes
- [ ] Updated `ARCHITECTURE.md` if architecture, state machine, or Runner WS protocol changed
- [ ] Updated `packages/protocol/fixtures/ws-messages.json` if Runner WS messages changed
- [ ] Generated Drizzle migrations via `bun --filter @kipivo/api db:generate` (if schema changed)
- [ ] Added/updated bilingual copy in `packages/i18n/messages/{en,zh}.json` (if UI text changed)
- [ ] Automated tests use local mocks/fixtures only (no live LLM or external API calls)
