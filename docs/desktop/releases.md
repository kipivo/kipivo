# Desktop builds, releases and verification

Use this guide to build, verify and install the MyGo desktop app. See [desktop architecture](./architecture.md) for data ownership, permissions and process lifetimes. The [terminal program](../cli.md) has its own archives and profile.

## Build a local package

Run these commands from the checkout on macOS arm64, macOS x64 or Windows x64 with the [workspace tools](../../mise.toml) and Rust 1.101 or newer.

```sh
bun install --frozen-lockfile
bun run build:desktop
bun run cli desktop verify-bundle
```

The output goes to `apps/desktop/dist/`. Building a package leaves any installed application and its data in place.

| Host    | ZIP name                                    | Other build outputs                                    |
| ------- | ------------------------------------------- | ------------------------------------------------------ |
| macOS   | `Kipivo-<version>-macOS-<arm64 or x64>.zip` | Matching `.release.json`                               |
| Windows | `Kipivo-<version>-Windows-x64.zip`          | Matching `.release.json` and portable `Kipivo/` folder |

On an unlocked Mac, also run `bun run cli desktop smoke`. This test opens a real window in a temporary home. The Windows verifier runs a headless task with the extracted program.

## Install or upgrade

1. Check that the ZIP and matching manifest came from a trusted build. Compare the SHA-256 with `archive.sha256` in the manifest. On macOS use `shasum -a 256` with the ZIP path. In PowerShell use `Get-FileHash -Algorithm SHA256` with that path. The macOS signature is ad hoc and the build has no Apple notarization step. Windows archives are unsigned.
2. Let active work finish and pause scheduled runs before changing installations. Work approved for sign-out or exit can continue without a window. Check for active runs before replacing a build. Close the app and keep a backup of the previous application outside the checkout. The application ZIP does not back up your chat history, tasks or settings.
3. Preserve the [profile](./architecture.md#persistence-and-isolation) separately. Keep backups private, including model keys and any chat or task data. Use a consistent snapshot while the profile is idle. Do not overwrite the installed profile with a development profile or copy an old database into a different format.
4. On macOS, extract and move `Kipivo.app` to Applications. On Windows, extract the complete `Kipivo` folder and start `Kipivo.exe` beside its `Helpers` and `Resources` directories.
5. Confirm the expected version and check the selected project and connection. If you need to roll back, quit the new build and restore the archived application. Retain the data backup until you have checked compatibility.

### Duplicate macOS search results

The current build leaves the app inside its ZIP. Older checkouts may still contain a loose `Kipivo.app`. Use **Show in Finder** to check the path of each result before removing an obsolete build. Inspect the installed version with these read-only commands.

```sh
plutil -extract CFBundleShortVersionString raw /Applications/Kipivo.app/Contents/Info.plist
plutil -extract CFBundleIdentifier raw /Applications/Kipivo.app/Contents/Info.plist
```

The current bundle ID is `com.kipivo`. A search result ending in `.service` can be a tracked Linux unit file in another repository. Leave unrelated source and backup files in place.

## Development and Rust

[Desktop targets](../../apps/desktop/scripts/lib/target.ts) map the Node process architecture to Go, Rust, executable formats and archive names. The [Go environment](../../apps/desktop/scripts/lib/environment.ts) fixes `CGO_ENABLED=0`, `GOOS=darwin` or `windows`, `GOARCH=arm64` or `amd64`, the matching CPU baseline (`GOARM64=v8.0` or `GOAMD64=v1`) and `GOTOOLCHAIN=local`. It disables per-user configuration and parent workspaces with `GOENV=off` and `GOWORK=off`. Each task has an explicit list of inherited variables and permitted path overrides.

[Go commands](../../apps/desktop/scripts/lib/go.ts) share `-trimpath` and `-buildvcs=false`. Only the binding generator keeps source paths so MyGo can recover parameter names and comments. Live development links the Vite port into the host. The release planner fixes the entry point, symbol stripping, MyGo production setting and [public sign-in origin](../../apps/desktop/scripts/lib/release-site.ts). The build resolves `APP_URL` from the release environment or the root `.env`. A loopback origin from the development file selects the default public site for packaging. An explicit release override must be a public HTTPS origin. It passes the validated HTTPS origin to the Go linker without exporting the file's other settings. The two read-only exceptions are `gofmt` from the selected Go installation and the import boundary test's nested `go list`, which inherits the parent's isolated environment.

Workspace and desktop automation share lazy-loaded `citty` CLIs in [scripts/cli.ts](../../scripts/cli.ts) (`bun run cli`) and [apps/desktop/scripts/cli.ts](../../apps/desktop/scripts/cli.ts), covering checks (`check`), database tasks (`db`), Playwright (`browser`), `doctor`, `clean`, `ci detect-desktop` and `release bump-build`. [Architecture checks](../../scripts/architecture-checks/run.ts) enforce package dependency allowlists, browser/server separation, intra-package circular import detection and fine-grained directory layering rules.

Run `bun run --filter desktop prepare:host` once, then `bun run cli desktop dev-host` for Go-only edits. Preflight checks the embedded UI and the executable Rust helper. Use `bun run --filter desktop build` to refresh the embedded UI, `bun run cli desktop runtime` to refresh the helper and `bun run dev:desktop` for Fast Refresh. Run `bun run cli desktop dev --test` for the Fast Refresh regression test.

Both `bun run dev:desktop` and `bun run build:desktop` build `kipivo-core` for the selected Rust target (requiring Rust 1.101+ for Cargo's release `trim-paths = "object"` path sanitization, matching Go's `-trimpath`). [The helper task](../../apps/desktop/scripts/core.ts) reads the executable from Cargo's compiler artifact messages, including when a custom target directory is configured. It checks architecture and version before replacing the cached helper. Cargo tasks look in `$CARGO_HOME/bin` (by default `~/.cargo/bin`) before searching the remaining `PATH`.

The desktop bundles one native helper. Both the helper and the standalone CLI link the Rust agent library. Bun and Node run workspace scripts. Project search runs inside the Rust analysis library. Workspace tool versions are checked against [mise.toml](../../mise.toml).

## Desktop releases

The [desktop mark](../../apps/desktop/src/kipivo.svg) is also the WebView favicon. The [native icons](../../internal/nativeui/icons/) use the 256px and 32px PNG frames from [icon.icns](../../apps/desktop/resources/icon.icns) for the development Dock, Windows window and notification area. The macOS menu bar uses a transparent black template of the same paths. The signed macOS app uses the multi-resolution ICNS directly. Verification checks its file name, bytes and bundle identifier. On Windows the [icon tool](../../apps/desktop/scripts/winicon/main.go) writes a multi-resolution icon resource into the isolated Go staging directory and compares the resulting executable's icon group with the source artwork. The tool is a build dependency only.

[CI](../../.github/workflows/ci.yml) checks branch pushes and pull requests without creating desktop archives or allocating macOS runners by default. For desktop, native, agent or shared build changes, it compiles the Windows host without keeping an executable and runs the Windows profile, lock, terminal and Rust formatting/Clippy/unit tests. Linux and Windows run Rust tests across the workspace. A manual CI run can opt into `macos` native checks, including the Seatbelt tests.

[Release](../../.github/workflows/release.yml) defaults to `windows-2025` for a manual build. Select `macos-15` for Apple silicon or `all` for both. The `package` option controls artifact upload. Manual runs do not publish a GitHub Release.

A `v*` tag builds and verifies both desktop archives and the terminal archives. The publishing job has write permission and creates a GitHub Release for that tag. The hosted matrix omits Intel macOS. Build on an Intel Mac for x64. Local builds follow the Node process architecture.

Windows produces an unsigned portable ZIP containing `Kipivo/Kipivo.exe`, `Helpers/*.exe` and `Resources/`. The verifier checks x64 PE headers, the host GUI subsystem, versions and file hashes. The background test exercises the released executable without opening WebView2. Full window smoke tests run locally on macOS.

Windows uses a protected profile ACL, file locks and ConPTY for user-approved `cmd.exe` sessions. Only native executable files are discovered for CLI integration. The host disables ACP terminals because the Seatbelt helper requires macOS. Headless browser automation is unavailable on Windows.

The [desktop release metadata](../../apps/desktop/scripts/release.json) holds the build number. Use `bun run cli release bump-build --dry-run` to preview the next value and omit `--dry-run` to write it. No helper archives are downloaded during packaging.

The [release resolver](../../apps/desktop/scripts/lib/release.ts) reads the application version from [package.json](../../apps/desktop/package.json) and the Rust helper version from `[workspace.package]` in the [root Cargo.toml](../../Cargo.toml). Development and release commands link the application version into Go. Direct Go builds use `0.0.0-dev`. Increment the build number when publishing a new build. The verifier checks both macOS version fields against these inputs.

[Runtime preparation](../../apps/desktop/scripts/runtime.ts) stages `kipivo-core` before replacing the runtime cache. Release builds use an [isolated Go package directory](../../apps/desktop/scripts/lib/release-inputs.ts) with links to the Go sources and module files on macOS and private copies on Windows. Each release builds its own WebView and helper. Desktop and terminal archives use the same [artifact utilities](../../scripts/workspace/artifacts.ts) for SHA-256 checksums and target-specific Rust notices. The desktop also includes notices from its Go and WebView dependencies.

The [release manifest](../../apps/desktop/scripts/lib/release-manifest.ts) is generated beside the ZIP. It records the target triple, version, build number, byte sizes and SHA-256 of the ZIP, host and Rust helper. These hashes cover the final binaries after platform-specific processing. The verifier checks the ZIP before extraction and the extracted files before execution. A matching pair detects stale or damaged artifacts. Authenticity still depends on the distribution channel and signing.

[Publication](../../scripts/workspace/publish.ts) replaces the [target-specific outputs](../../apps/desktop/scripts/lib/release.ts) in `dist` only after verifying the staged app and the extracted ZIP. Only Windows also publishes a loose application folder. It reserves a backup directory on the same filesystem and restores prior outputs if a rename fails. A forced termination can leave a `.publishing` directory under `dist` or `.cache`. Subsequent publishers stop to preserve that backup. Inspect the existing outputs and restore any missing previous files before removing an interrupted reservation.

Vite serves the UI on loopback in development. Fast Refresh retains React state when possible. The signed bundle ignores the Vite startup URL.

The [analysis library](../../crates/analysis/src/lib.rs) handles project search. The [core](../../crates/core/src/main.rs) supplies Git reads, diff calculation, Tree-sitter tools, streaming model requests and the macOS Seatbelt sandbox used for ACP terminals. The Go host retains native permission decisions, patch approval and desktop edits. Run `bun run cli check rust test` for the Rust workspace suite.

For comparable edit and link timings, run the [host benchmark](../../apps/desktop/scripts/bench-host.ts) with `bun run cli desktop bench-host` on the same machine. It excludes WebView builds, startup and packaging.

## Verification

[Native WebView tests](../../apps/desktop/workbench_e2e_test.go) exercise actual controls, local Git, patch edits, PTY output, background jobs and account transitions. Test-only pickers and consent callbacks use disposable directories. [Optional integration tests](../../README.md#develop) cover installed CLI processes with local model fixtures and this monorepo's Kipivo API with an isolated PGlite database.

The [bundle verifier](../../apps/desktop/scripts/lib/bundle-verify.ts) checks the staged app and the app extracted from the archive. It requires a single app in the archive, an exact contents list, readable nonempty files, executable helpers and host, pinned helper versions and matching architectures, the Go version, module, entry point and exact release settings, and, on macOS, the code signature and stripped host symbols. During packaging, the verifier compares the embedded sign-in origin in both copies against the build input. The host's `--verify-production` command checks the actual MyGo mode with its environment override removed, rejects a linked development port, and reports the app version before opening any window or reading a profile.

On tags the release workflow publishes the verified desktop ZIP and manifest along with separate [terminal archives](../cli.md#build-from-source) and their checksums. The Linux jobs build only the terminal. [The packaged service test](../../internal/host/packaged_test.go) checks the extracted Git helper against an unborn repository before launching the packaged executable in a disposable home with a local model endpoint. The extracted host runs the queued task, exercises the read-only project tools and saves the final answer. This runs without a window. [Smoke verification](../../apps/desktop/scripts/smoke.ts) also checks that the signed app opens a visible WebView on an unlocked Mac. The remaining Go and WebView integration suites compile a test host from the checkout and use helpers from the extracted app. Tests use disposable accounts and model fixtures.
