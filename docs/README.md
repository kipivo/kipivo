# Kipivo Docs (`docs.kipivo.com`)

Standalone bilingual (`en` / `zh`) static documentation site built with **TanStack Start + Fumadocs** (`fumadocs-core`, `@fumadocs/base-ui`, `fumadocs-mdx`).

## Local Development

```sh
bun --filter @kipivo/docs dev
```

Opens at `http://127.0.0.1:4321`.

## Static Build (SSG)

```sh
bun --filter @kipivo/docs build
```

Outputs a fully pre-rendered static site into `docs/dist/client`, including:

- Localized HTML pages (`/en/...`, `/zh/...`, and root `/index.html` redirect)
- Pre-computed static server function payloads for instant client-side navigation without a backend
- `/search.json` (multilingual offline search index)
- `/sitemap.xml` and `/robots.txt` for `https://docs.kipivo.com` (overridable at build time via `KIPIVO_DOCS_URL`)

## Deployment (`docs.kipivo.com`)

Deploy `docs/dist/client` to any static host (Cloudflare Pages, Vercel, Netlify, or GitHub Pages):

- **Build command**: `bun --filter @kipivo/docs build`
- **Output directory**: `docs/dist/client`
- **Optional environment variables**:
  - `KIPIVO_DOCS_URL` (defaults to `https://docs.kipivo.com`)
  - `KIPIVO_PUBLIC_URL` (defaults to `https://kipivo.com`, used for Console links)
