# ADR-0005: Database-backed provider credentials and host-controlled web search

- **Status**: Implemented
- **Date**: 2026-12-26
- **Owners**: API (`apps/api`), Database (`packages/db`), Desktop Host (`internal/host`)

## Context

Kipivo needs a DeepSeek web-search capability that works for both the web
application and the desktop worker. DeepSeek offers server-side conversation
tools (`deepseek_web_search` and `deepseek_read_url`) as well as a standalone
Search API. The server-side tools use provider-specific message blocks and
continuation signatures that the generic agent adapter does not currently
model.

The web app and signed-in devices need a shared account credential. The API owns authenticated users, PostgreSQL access and same-origin RPC. An official desktop model profile already holds a local key for direct model requests. Using that key for a user-requested search must keep it on the device and the official DeepSeek endpoint. A local profile should support search without provisioning an account.

## Decision

### 1. Store provider credentials in PostgreSQL with application-layer encryption

Add a user-scoped `provider_credentials` table in `packages/db` with these
logical fields:

- `id`, `user_id`, `provider`, and `purpose`
- encrypted key material as `bytea`
- encryption `key_id` and a non-secret display hint such as the final four
  characters
- `created_at`, `updated_at`, `last_used_at`, and optional `revoked_at`

The initial purpose is `web-search` and the initial provider is `deepseek`.
The table is generic so model credentials can use the same ownership and
rotation rules later. A unique constraint covers `(user_id, provider, purpose)`
for the default credential. Named profiles can be added only when a second
real use case requires them.

The API encrypts keys before writing them with AES-256-GCM. The active 32-byte
encryption key is supplied as a deployment secret such as
`CREDENTIALS_KEY`, never stored in PostgreSQL. The ciphertext envelope
contains a version, key id, nonce, and authentication tag. Associated data
binds the ciphertext to the user, provider, purpose, and credential id, so a
row cannot be moved between accounts or purposes without failing decryption.

Key rotation uses a small server-side key ring. New writes use the active key
id. Reads accept the active and still-supported previous ids, then re-encrypt
with the active id on the next update. Database backups therefore contain only
ciphertext, while the deployment secret remains the root of trust.

### 2. Keep credential APIs write-only and metadata-only on reads

Authenticated RPC procedures expose:

- `credentials.list`, returning provider, purpose, `hasKey`, key hint and
  timestamps
- `credentials.set`, accepting a key once and returning only metadata
- `credentials.remove`, revoking and deleting the credential
- `webSearch`, accepting a query and bounded options without accepting a key

Every procedure derives `user_id` from the Better Auth session. Callers cannot
select another user by passing an id. The key is rejected when it is empty,
contains control characters, or exceeds the configured length. It is never
returned by an API response, stored in browser storage, included in a desktop
binding, or written to logs and task transcripts.

### 3. Run account searches in the API service

The API decrypts the credential only for the duration of an outbound request
to `POST https://api.deepseek.com/v1/tools/search`. It applies a timeout,
query length limit, result-count limit, response-size limit, and per-user rate
limit. It returns a sanitized result shape containing title, URL, snippet,
summary, site name, date, authority, and citation metadata. Raw request
headers, keys, and provider diagnostics stay inside the API service.

Both paths use the [standalone Search API](https://api-docs.deepseek.com/api/search/). The generic agent loop receives a structured tool result with source URLs and can continue across the supported provider protocols.

### 4. Let the desktop host mediate the capability

The desktop advertises `web_search` only for eligible foreground connections. It supplies a typed tool definition with `query` and optional `count` and labels web search separately from project search. Model prompts ask for public queries, source citations and an explicit warning when current data is missing. The host treats results as untrusted text.

| Connection state                                                          | Request route                                                                          |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Disabled locally, disabled on the connection or running a background task | Omit the tool and deny dispatch.                                                       |
| Signed in with a valid desktop token                                      | Use the account endpoint. Only HTTP 409 with `NOT_CONFIGURED` allows the direct route. |
| Local profile with an eligible primary DeepSeek connection                | Require a positive public capability check, then send the query directly to DeepSeek.  |
| Local profile using a proxy, another provider or an unkeyed connection    | Omit the tool.                                                                         |

Each lookup from a local profile requires a fresh anonymous `GET /api/capabilities` on the configured site. The desktop requires an explicit `webSearch: true` response and refuses redirects, unavailable services and invalid responses. The check carries no query or credentials. This lets a deployment disable searches from local profiles without collecting their terms. Signed-in clients use the account endpoint's decision. The local `WEB_SEARCH_ENABLED=false` override can only disable access.

The direct client uses only the key of the selected primary HTTPS connection on `api.deepseek.com` and the standard API paths. A display name or fallback connection cannot supply a key. The request goes to the fixed `/v1/tools/search` endpoint with redirects disabled. Only `query`, `count` and `need_content: false` are sent in the body. No original prompt, local file path, account bearer or tool metadata is added. The host limits direct attempts to four per turn and each lookup to 20 seconds, eight results and 512 KiB of response data.

This does not create a separate local search credential or upload a model profile to the account. API authentication, rate-limit and upstream failures stop the lookup without an automatic second request. The [direct route](../../internal/host/deepseek_search.go) and [account service](../../packages/rpc/src/server/web-search.ts) keep provider diagnostics and headers out of tool results.

### 5. Explain which key is in use

The profile projection exposes only whether direct search is available. The model editor has an enabled-by-default search switch and warns that queries go to DeepSeek and may incur charges. Account settings report the separate encrypted credential and its four-character hint. Keys are never returned by a settings read. The connection switch disables both search routes.

## Explicit Non-Goals

- Do not use macOS Keychain, Windows Credential Manager, browser storage, or a
  second local credential file for the account search key.
- Do not return decrypted account keys to the WebView, Go worker frames, Rust helper,
  relay, task store, or saved conversation history.
- Do not add DeepSeek's provider-specific server tools to the generic adapter
  until their message blocks and continuation signatures have first-class
  types and tests.
- Do not make the database encryption key itself recoverable from the database.
  Losing the deployment secret makes ciphertext unrecoverable by design.
- Do not upload existing local model profiles automatically. Migration requires
  an explicit user action and a separate review of the local-to-account trust
  boundary.

## Consequences & Verification

The database becomes the account-level source of truth and makes a configured
search key available on authenticated devices. A database breach alone yields
ciphertext, while compromise of both the database and deployment secret still
reveals keys. The API deployment must therefore protect the encryption secret,
restrict database access, use TLS, and handle backups as sensitive material.

The verification suite covers the following boundaries.

- Drizzle schema and migration tests for ownership, uniqueness, deletion, and
  encrypted-at-rest values
- crypto tests for tampering, associated-data mismatch, and key rotation
- API tests proving keys are absent from responses, logs, and serialized task
  payloads
- Search API tests for bounds, rate limits, provider errors, citation mapping,
  and a disposable fake upstream
- [local search policy tests](../../internal/host/search_policy_test.go) for permission changes, disabled clients and communication failures
- [desktop search tests](../../internal/host/deepseek_search_test.go) for local profile weather lookups, key selection, malformed results, cancellation, limits and account fallback
- architecture checks preventing credential modules from being imported by
  browser UI or Rust helper code
