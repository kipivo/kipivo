# Kipivo docs

The public site uses Fumadocs MDX on TanStack Start and the Bun preset for Nitro. It runs independently of the API and database.

## Editing a page

Run `bun run dev:docs` from the repository root and open [the local site](http://127.0.0.1:3200/docs). Put the article under [content/docs](./content/docs/) and add its page ID to [meta.json](./content/docs/meta.json). The file `desktop.mdx` maps to `/docs/desktop`. Link between articles with public paths so links work on direct visits.

Keep private credentials, project files and account details out of examples. Use the labels shown by the app. When changing a CLI command, check the [guide shipped with the executable](../../docs/cli.md) as well as the public page.

## Checking a change

From the repository root, run both checks.

```sh
bun run cli check docs
bun run --filter docs build
```

The first check validates Markdown and MDX links, sidebar page IDs and literal Bun script names. It never executes code blocks. Check commands with a disposable profile and test project.

The build invokes [the page check](./scripts/check-pages.ts) against the generated server handler. It renders the home page and every article, checks local stylesheets and resolves links and fragments against the initial HTML. After building, `bun run start:docs` starts the production server. Stop the development server first if both use the same port.
