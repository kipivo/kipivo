# Shell, identity and launcher acceptance

[Standard and fixtures](../e2e.md#environments-and-fixtures) · [Current controls](../interactions.md#available-today) · [Foundation plan](../plans/foundation.md) · [Record results](../e2e.md#result-record)

These cases exercise existing surfaces. The [regression matrix](../verification.md#phase-01--regression-checks) defines regression checks. W is the browser, N native development, P the packaged app, H a live HTTP server and L a launcher.

## E01 Browser home

**W** · Open the home page without MyGo or the API. Reload at 1000 × 680 and 480 × 440.

A decoded logo, the Kipivo Next heading, browser preview status and three appearance choices are visible. Expect a same-origin session check, a usable login form at `/login` and no workspace data. Verify no horizontal overflow or uncaught errors.

Navigate through the appearance group by keyboard. Check its accessible name and focus, then reload with storage unavailable. A failed preference read still allows a choice in this window.

## E02 Native window

**N** · Open the development window and resize to its minimum. Compare build details with the running machine.

Loading resolves to version or development label, OS and architecture. No browser fallback. In a separate fault test, a rejected info call leaves the shell usable with an error.

Restore the original size and check that the selected appearance persists without another launch. If a bridge fault needs an instrumented build, record that build separately.

## E03 Offline package

**P** · Cold launch offline, quit the process completely, reopen the same artifact.

Both launches display the bundled identity, native details and login form. No remote assets or running servers are needed to display this screen. Check that the workspace stays hidden. Record the build identity.

Verify the app identifier and launch from the build output with a test-owned profile. Use a process-level network observation to check for external asset requests. A window that works only with Vite running fails this case.

## E04 Appearance

**W, N, P** · Change appearance by pointer and keyboard. Reload or relaunch with the opposite OS theme. Switch back to system mode and change the test OS appearance.

Exactly one radio is selected. The saved choice survives. System mode tracks OS changes. Use the [first-paint matrix](../design-system.md#first-paint-acceptance) for R3. Record the initial document, native background and settled state independently.

## E05 HTTP routing

**H** · Start with valid settings. Read `GET /api/health`, call an unknown path, then `POST /api/rpc/me` with no session.

Health returns 200 and `{"ok":true}`, the unknown path returns 404 and anonymous identity returns 401. Verify both server variants.

Repeat with missing server settings and an unavailable disposable database as separate startup tests. Require a failed start with no usable API and no secrets in the error. A successful health response on a running service cannot establish continuing database availability.

## E06 Sign-in and revocation

**H** · Sign up a synthetic user, sign out, try an incorrect password, then sign in. Call `me()`, try untrusted sign-out, then valid sign-out. Replay the old session.

The authenticated identity matches the fixture. Invalid login fails. Untrusted sign-out returns 403 and leaves the session usable. The final replay returns 401. Test [renewal](../verification/postgres.md#r1-session-renewal) and [rollback](../verification/postgres.md#r5-registration-rollback) separately.

Use a test client with an isolated cookie jar and the configured same-origin header. Follow the request shapes in the [API tests](../../apps/api/src/app.test.ts) over real HTTP. Keep cookie material in memory only.

1. Send a unique synthetic name, email and password to `POST /api/auth/sign-up/email`. Verify the new session, then `POST /api/auth/sign-out`.
2. Try `POST /api/auth/sign-in/email` with a wrong password and verify `POST /api/rpc/me` still returns 401. Sign in with the valid fixture credentials and verify `GET /api/auth/get-session` and `me()` identify the same user.
3. Attempt sign-out with an untrusted origin. Expect 403 and confirm the existing session still works. Sign out from the trusted origin, check that the session is absent and submit the former cookie to `me()`. Expect 401.
4. Record only status codes and identity-match booleans. Repeat on the built service with a fresh test identity. Dispose of the test database according to the [test database rules](../verification.md#database-selection).

## E07 Launcher matrix

**L** · Use separate runs with one failure condition at a time. First establish a successful start and clean shutdown for each command. Use an isolated environment with valid API settings and a disposable database. Stop if a non-test process owns the address and record that variant as Blocked. Never evict an existing listener.

| Entry              | Command from repository root                                             | Success signal                                                                  |
| ------------------ | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| Web development    | `bun run dev:web`                                                        | Kipivo browser preview on `127.0.0.1:5173`                                      |
| Native development | `bun run dev`                                                            | One Next window with build details from Go and an owned Vite listener on 5173   |
| Web preview        | After `bun run build:web`, run `bun run --cwd apps/desktop vite preview` | Built home page on `127.0.0.1:5173` (`preview.host` pinned to IPv4 loopback)    |
| API development    | `bun run dev:api`                                                        | E05 on `127.0.0.1:3001`                                                         |
| API preview        | After `bun run build:api`, run `bun run --cwd apps/api vite preview`     | E05 on `127.0.0.1:3001` (`preview.host` pinned to IPv4 loopback, `cors: false`) |
| Built API          | After the API build, run `bun run start:api`                             | E05 on `127.0.0.1:3001`                                                         |

- **Busy port.** Bind a test HTTP server returning a distinct marker on the IPv4 target address (`127.0.0.1:5173` or `127.0.0.1:3001`). Start each applicable command with valid settings and no overrides. Require a port conflict, nonzero exit and no fallback listener (including no silent fallback to IPv6 `::1` during `vite preview`). The fixture still returns its marker. For native development, assert that no window opens, even briefly. Release the fixture and repeat the successful start.
- **Invalid override.** Keep the assigned and alternate ports free. Run the app's Vite dev and preview commands directly from its workspace with `--port 0` and a different free port in separate attempts. For API dev, preview and built startup, set one of `PORT` or `NITRO_PORT` to a conflicting value, then separately supply `NITRO_UNIX_SOCKET`. Expect nonzero exit naming the rejected option or key, with no new listener. A busy port, missing build or missing database cannot satisfy this check.
- **Root settings.** In a disposable checkout, provide valid API settings only through the root `.env`. Start API preview from `apps/api` with no inherited server settings or app-local files. Check E05. Repeat with a conflicting shell port overriding a valid file value, then with a required key missing. A configuration failure must identify the key without disclosing its value.
- **Lifetime.** Start Web and native development concurrently in an isolated test profile. Exactly one owns 5173. If Web wins, no native window opens. Interrupt the owner and confirm the port becomes free. In a separate native run, simulate loss of the owned listener and verify the launcher stops the native session.
- **Build exception.** Check [R7](../verification.md#candidate-snapshot) on the same source tree. Internal prerendering must produce the home page even though normal preview rejects port zero.

Record the entry, variant, expected and observed exit categories, listener ownership before and after, and window count where applicable. A timeout or an unrelated error fails the variant. Keep each variant's result visible when reporting E07.
