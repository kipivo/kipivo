# M14: Design System (`DESIGN.md`), UI Visual Polish, and Production Distribution

> Prerequisites: M6–M13 core information architecture and capabilities landed stably with `bun run check` all green. Read [AGENTS.md](../../AGENTS.md) and [ARCHITECTURE.md](../../ARCHITECTURE.md) before starting.
> **Hard constraints**:
>
> - Public Web marketing and docs pages (`landing.tsx`, `(marketing)`, `(docs)`) must never import `@kipivo/blocks` or `@kipivo/client`, preserving minimal initial bundle size and full SEO.
> - Desktop auto-updates must verify signatures; plaintext HTTP update downloads are forbidden.

## 1. Objective

Now that the three-pane Bot workbench information architecture is finalized, execute a systematic visual and interaction polish pass and complete production observability, one-command self-hosted deployment, and Desktop distribution.

## 2. Deliverables

### 2.1 Design System and Three-Client UI Polish

- Author root `DESIGN.md`: codify Kipivo's visual language (typography hierarchy, density and spacing rhythm, light/dark contrast standards, semantic status colors, micro-interaction durations/easings, and empty/error-state copywriting principles).
- **Web / Desktop workbench polish**:
  - Realize "calm on the surface, rigorous underneath": trim redundant chrome and repetitive helper copy, and unify responsive collapse behavior and keyboard shortcuts across the three panes (Bot/Activity list -> conversation stream -> Proof-of-Work drawer);
  - Polish public marketing and documentation pages (`(marketing)` / `(docs)`), pairing M10 Paraglide with full `"en"` / `"zh"` SEO routing and minimal bundles.
- **Mobile native feel polish**: further refine `@expo/ui` native navigation, haptic feedback, and approval interactions on iOS while keeping the Android fallback equally crisp and consistent.

### 2.2 Production Observability and Self-Hosted Deployment

- `apps/api`:
  - Add `GET /healthz` (checking PostgreSQL and Redis connectivity) and `GET /readyz`;
  - Standardize structured JSON logging (including `request_id`, `workspace_id`, `run_id`) and security audit logging for sensitive actions (login, approval allow/reject, runner register/revoke, credential changes).
- Add production deployment assets:
  - `apps/api/Dockerfile` and `apps/web/Dockerfile` (lightweight multi-stage builds);
  - `docker-compose.prod.yml` and `.env.example` (complete one-command self-hosting guide).

### 2.3 Desktop Multi-Environment Configuration and Auto-Updates

- `apps/desktop`:
  - Allow users on the signed-out screen to configure a custom self-hosted control plane URL (enforcing HTTPS for non-loopback hosts, persisted to local config rather than relying solely on compile-time `KIPIVO_DESKTOP_API_URL`);
  - Integrate Tauri's signed auto-updater (`tauri-plugin-updater`) and a GitHub Releases packaging workflow (macOS DMG / Windows / Linux).

## 3. Acceptance Criteria

1. `apps/api` unit tests cover `/healthz` healthy responses, `503` when dependencies are unavailable, and security audit log emission.
2. `apps/web` production build passes with zero `blocks` / `client` / Story CSS leakage in `(marketing)` / `(docs)` routes.
3. `docker compose -f docker-compose.prod.yml config` validates cleanly.
4. `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` and `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` pass.
5. `bun run check`, `bunx turbo run typecheck build`, `bun run scripts/smoke-runner.ts`, and `bun run test:e2e` are all green.
