# Cloud Sandbox and Billing

[Architecture Overview](../ARCHITECTURE.md)

## Sandbox Computers and Browser Takeover

- The control plane manages persistent Computers via `SandboxProvider` in `apps/api`. The Docker development adapter allocates a dedicated container and named volume per Computer; Team Computers are shared per Space, while Private Computers bind to a single Bot within the Space. The control plane registers a dedicated runner and token for each container; the `kind` advertised in `hello` is verified against the authenticated database record. Project preparation runs through a dedicated Provider interface, while agent execution reuses the standard `run.start` protocol, repository checks, and approval pipeline.
- Browser access is held exclusively by a managed process inside the container. Humans stream frames and input via authenticated control-plane endpoints while agents observe and act through container tools. The browser process serializes writes and takeover leases, forcing the agent to re-observe the page after a lease ends or expires. When tools encounter login, CAPTCHA, Passkey, or payment walls, they request `human_takeover`, notifying the workspace owner via conversation card and Mobile push.
- The Fly Machines adapter manages microVMs and encrypted persistent volumes keyed by Computer ID inside a dedicated Fly app with no public services registered. The control plane invokes only internal setup, project prep, browser, and billing-lease operations. Sensitive inputs and outputs use application-layer encryption, and runner credentials stay in a protected guest directory—never in Fly machine configs, arguments, or logs.
- Cloud instances commit a Credits reservation before starting. Guests shut down automatically when their short billing lease expires—even if the control plane becomes unreachable—and renewals re-check quotas and balances. Run states and runner protocols remain unchanged.

## Hosted Billing and Credits

- Self-hosted deployments without hosted capabilities or billing keep all local runner, model, and upload flows working. BYOK calls track usage only; hosted models and Cloud Sandboxes bill per workspace.
- Monthly plan grants tie to the subscription billing period and expire at period end, issued idempotently per cycle upon Stripe renewal payment. Purchased top-ups never expire and remain usable after downgrades.
- Atomic Credits reservations and settlements consume balances in FEFO order: current monthly grant, time-limited promos (ordered by earliest expiry), then permanent top-ups. Released reservations return to their source bucket while expired balances stay expired. Refunds deduct from the original top-up ledger entry; any already-spent refunded portion records a deficit on that bucket counted against workspace available balance without altering other buckets' origin or expiry.
- `billing_plans` and `subscriptions` manage workspace quotas and Stripe subscriptions. `credit_buckets` stores sources and available balances, `credit_reservations` tracks deduction splits, and `credit_ledger` appends balance entries—all serialized under per-workspace transaction locks. `model_pricing` tracks effective-dated itemized rates, and metered usage writes to `usage_ledger` in integer micro-cents.
- Stripe webhooks verify raw-body signatures at `POST /api/stripe/webhook` with dual deduplication by event ID and business source. Checkout and Customer Portal require a workspace owner and redirect strictly to the control plane's configured Web Origin.

## Model Credentials and Hard Budgets

Model credentials belong to accounts and are encrypted with AES-256-GCM using `KIPIVO_CREDENTIALS_SECRET` (fallback `BETTER_AUTH_SECRET`), bound to account and credential ID. Custom model base URLs reuse MCP's outbound network validation. Workspace settings can override account defaults for model, reasoning effort, and approval mode, and both account and workspace spending caps apply simultaneously.

`scripts/rotate-encryption-key.ts` rotates model, MCP, and webhook ciphertexts in a single transaction using `OLD_KIPIVO_CREDENTIALS_SECRET` and `NEW_KIPIVO_CREDENTIALS_SECRET` (MCP reads remain backwards-compatible with ciphertexts previously encrypted under `BETTER_AUTH_SECRET`). Pause control-plane writes before rotation, then update the primary secret and restart.

BYOK presets cover OpenAI, OpenRouter, native and compatible Anthropic endpoints, DeepSeek, and self-hosted OpenAI-compatible/Ollama gateways. Custom endpoints require valid credentials and pass HTTPS, DNS, and public-address validation; private/loopback addresses are rejected and no runner inference proxy is provided.

Before every Cloud Bot LLM request, the control plane acquires an account transaction lock and reserves an estimated cost from context and max-output bounds. Upon completion, input (including cached tokens) and output tokens settle against configured cents-per-million rates (settling at the reservation amount if usage metadata is omitted, or releasing on failure with no valid usage). Periodic maintenance reaps orphan reservations older than 15 minutes. Daily and monthly windows use UTC. Missing pricing rates refuse inference when budgets are configured. Separate limits cap consecutive tool calls and identical repeated tool invocations per turn, and both cost and loop circuit breakers apply across all approval modes.
