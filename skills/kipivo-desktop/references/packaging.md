# Desktop builds and archive verification

Desktop targets are macOS arm64/x64 and Windows x64. Linux is CLI-only. Keep Linux targets out of desktop packaging.

Branch pushes and pull requests use [CI](../../../.github/workflows/ci.yml) for Ubuntu and Windows native checks without packaging or allocating macOS runners by default. Manually run Release to build a Windows x64 (default) or macOS preview. A `v*` tag push runs macOS and Windows checks, builds and verifies both archives, and publishes their ZIPs and manifests to GitHub Releases. Local packaging follows the host. Verify PE headers and Windows profile, locking and ConPTY tests for the unsigned portable ZIP. Keep the macOS signature, Mach-O and visible WebView checks on a Mac.

For version or checksum changes, follow [desktop releases](../../../docs/desktop/releases.md#desktop-releases). Use `bun run cli release bump-build` to update the [build number](../../../apps/desktop/scripts/release.json). The only helper is `kipivo-core`, built from the locked Rust workspace. Generate the matching `.release.json` with `bun run build:desktop` and verify the pair before uploading.

Trace the [target](../../../apps/desktop/scripts/lib/target.ts) and [Go plan](../../../apps/desktop/scripts/lib/go.ts) before changing build flags. Keep the Go host on `CGO_ENABLED=0`. The [release staging area](../../../apps/desktop/scripts/lib/release-inputs.ts) must leave development assets untouched.

For a sign-in origin issue, compare the [desktop workflow](../../../.github/workflows/release.yml) with the [release reader](../../../apps/desktop/scripts/lib/release-site.ts). A shell or CI value for `APP_URL` takes precedence over the root `.env`. A loopback value from the development file uses the default public site for packaging. Only the validated public HTTPS origin belongs in the executable. Keep the environment file and private settings out of the WebView and archive.

Follow the [verification matrix](../../../AGENTS.md#verification). The [archive verifier](../../../apps/desktop/scripts/lib/bundle-verify.ts) checks the extracted app, including its packaged background worker. The [smoke test](../../../apps/desktop/scripts/smoke.ts) also requires a visible WebView. See [verification coverage](../../../docs/desktop/releases.md#verification) to distinguish the packaged executable from tests using the checkout and shipped helpers.
