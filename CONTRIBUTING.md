# Contributing to Kipivo

Thank you for contributing to Kipivo. Before opening an issue or pull request, read [`ARCHITECTURE.md`](./ARCHITECTURE.md), [`DESIGN.md`](./DESIGN.md), and [`AGENTS.md`](./AGENTS.md).

## Human Accountability & AI-Assisted Contributions

Kipivo welcomes AI-assisted engineering when used responsibly, following the principles outlined in [Go Contributions in the LLM Era](https://go.dev/blog/llm-era):

1. **Humans are solely accountable.** You own every line of code, test, commit message, documentation, and issue you submit. Do **not** list AI tools or agents in `Co-Authored-By` trailers (enforced by `tools/commitlint.ts`).
2. **Self-review and full comprehension.** Curate and review every line of your diff before submitting. You must be able to explain _why_ every change exists and how it behaves under edge cases.
3. **Real-world impact over speculative churn.** Bug reports and fixes must establish concrete, reproducible impact (ideally with a regression test). Avoid speculative fixes for hypothetical scenarios, drive-by rewrites of unrelated files, or unmotivated micro-optimizations.
4. **Match repository architecture and design.** Follow the module boundaries in [`ARCHITECTURE.md`](./ARCHITECTURE.md), the visual system in [`DESIGN.md`](./DESIGN.md), existing ADRs in [`docs/adr/`](./docs/adr/README.md), and the naming/tooling conventions in [`AGENTS.md`](./AGENTS.md).
5. **Concise, honest descriptions.** Keep pull requests focused and reviewable. Write a clear summary in plain language explaining what changed, why, what was verified, and what remains unverified.

Pull requests that appear to be uncurated AI output, lack a clear justification, or cannot be explained by their author may be closed without review.

## Local Verification

Run the repository check suite from the root before opening or updating a pull request:

```sh
bun run check
```

For Go concurrency or storage changes, also run:

```sh
go test -race -count=1 ./internal/... ./apps/desktop/... ./apps/cli/...
```

## Commits

Follow [`commitlint.config.mjs`](./commitlint.config.mjs): `type(scope): subject` with lowercase types, kebab-case scopes, and headers within 100 characters. Keep commits focused so each change can be reviewed and reverted independently.
