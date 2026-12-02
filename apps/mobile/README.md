# Kipivo Mobile

Built on Expo SDK 58 with Expo Router, React Native, and iOS SwiftUI controls. Tapping Sign In opens `/mobile-sign-in` in the system browser. Web, Desktop, and Mobile share email/password login (plus GitHub OAuth when enabled on the instance). Upon confirmation, `kipivo-mobile://auth/callback` returns only a one-time PKCE code and state. The app verifies state, exchanges for a Bearer session, and stores it in SecureStore scoped by control-plane origin. Upgrading from legacy mobile versions requires signing in again. Mobile sends signed Bearer tokens through `@kipivo/client`, reads SSE streams via `expo/fetch`, and refreshes active queries on returning to foreground.

## Development Builds

Run `bun install` from the repository root. Set `EXPO_PUBLIC_API_URL` in `apps/mobile` to the shared HTTPS origin reachable by the phone for Web and API. Instance admins can set `KIPIVO_ALLOW_SIGNUP=0` or `false` to disable email sign-up, or `KIPIVO_ALLOWED_EMAILS` for a comma-separated case-insensitive allowlist. Run `bun run db:migrate` before starting the API.

1. Run `bunx eas-cli whoami` to confirm you are logged in with access to the linked `kipivo/kipivo` Expo project.
2. Configure APNs credentials for iOS and FCM v1 credentials for Android in Expo. Set `EXPO_PUBLIC_API_URL` in the EAS `development` environment and upload Android's `google-services.json` as the `GOOGLE_SERVICES_JSON` file variable (read by Expo config as `googleServicesFile`).
3. From `apps/mobile`, run `bunx eas-cli build --profile development --platform ios` or `bunx eas-cli build --profile development --platform android`, and install the build on a physical device.
4. Run `bunx turbo run dev --filter=@kipivo/mobile` and open the dev server on device.

If your Expo project requires push access tokens, set `EXPO_ACCESS_TOKEN` in the API deployment environment.

## OTA Updates

Install a native build containing `expo-updates` once. Cold launches automatically check for updates while booting immediately from the cached or embedded bundle. After background download finishes, the next cold launch loads the matching update; offline launches continue to work from cache.

| EAS Build Profile | Update Channel | Purpose                                    |
| ----------------- | -------------- | ------------------------------------------ |
| `development`     | `development`  | Dev client backed by Metro                 |
| `preview`         | `preview`      | Internal distribution & OTA device testing |
| `production`      | `production`   | Store & release builds                     |

Android APKs built by GitHub Actions also target the `production` channel configured in `app.json` headers; EAS Build uses the profile's channel. Configure matching `EXPO_PUBLIC_API_URL` values in EAS `preview` and `production` environments and publish OTA updates using the same environment.

Pushing a `mobile-v*` tag or manually triggering the Android release workflow publishes an `arm64-v8a` APK. Android native configuration changes on `main` warm the Gradle cache for tag builds.

1. Run `bun install --frozen-lockfile` and `bunx turbo run compile --filter=@kipivo/i18n` at repo root. From `apps/mobile`, run `bunx eas-cli build --profile preview --platform all` and install the build.
2. Publish JS, TS, and UI changes with `bunx eas-cli update --channel preview --environment preview --message "Describe the update"`. Launch online, wait for download, force-quit and relaunch to confirm the update, then test offline relaunch from cache.
3. For initial production OTA, ship a fresh native build via `bunx eas-cli build --profile production --platform all` or the Android release workflow, then publish compatible updates with `bunx eas-cli update --channel production --environment production --message "Describe the update"` (add `--platform android` or `--platform ios` for a single platform).

The `fingerprint` runtime version policy computes platform fingerprints at build and publish time. Native module, native config, or approval delegate changes require a new native build for the updated fingerprint. Always publish with the same `EXPO_PUBLIC_API_URL` as the target build. If Android builds use Firebase, point `GOOGLE_SERVICES_JSON` on the publishing machine to the same file (EAS Build secret files are cloud-only). Inspect local fingerprints before publishing via `bunx --no-install expo-updates runtimeversion:resolve --platform android --workflow managed` (or `--platform ios`) and compare with the target build's runtime version.

Kipivo's Bun patch scopes `ios.infoPlist` changes to the iOS fingerprint. Android keeps the fingerprint it had with an empty plist. Shared native inputs, including the URL scheme and control-plane origin, still affect both platforms. The mobile regression test runs the same `expo-updates runtimeversion:resolve` command used for PR previews.

## Real-Device Acceptance

1. Sign in with email/password on Mobile and approve in the browser. Verify projects and bound online runners appear in the app. Tap "Enable run notifications" and grant notification permissions.
2. Create a Bot on Mobile with a runner-bound default project, executor, and preferred local runner. With one online runner, verify it is pre-selected and can switch back to "Automatic". Dispatch a file-changing run, then take the preferred runner offline and verify a second dispatch queues and executes upon reconnect.
3. Trigger approval notifications in foreground, background, and cold-start killed states; confirm tapping opens the run detail screen for standard runs and the conversation + approval card for Bot approvals.
4. Inspect run summary, check results, and file diffs; approve and verify final merged status. Repeat with a truncated diff and verify the confirmation guard appears before merging.
5. Dispatch another run and reject with feedback to verify navigation to the child run. Trigger a failed run and verify the failure notification opens the matching run detail screen.

Local automated checks: `bunx turbo run typecheck --filter=@kipivo/mobile`, `bunx expo-doctor` inside `apps/mobile`, and `bun run check` at repo root.

## PR previews

The Mobile PR preview workflow publishes mobile and shared-client changes from same-repository PRs to an EAS branch named `pr-<number>`. Install the platform's **pr-preview development build** linked in the PR comment and scan its QR code. Each code opens the update group for the displayed commit. The comment is updated in place on subsequent pushes.

Set the Actions secret `EXPO_TOKEN` for the linked Expo project. In the EAS `preview` environment, configure `EXPO_PUBLIC_API_URL`. If Android uses Firebase, configure the EAS file variable `GOOGLE_SERVICES_JSON` and set the Actions secret `PREVIEW_GOOGLE_SERVICES_JSON_BASE64` to the base64 contents of that same file. Prepare EAS internal signing credentials and register iOS test devices before requesting their first build.

The workflow matches each platform against a finished internal `pr-preview` build with the same runtime version. To create a missing binary, use **Actions → Mobile PR preview → Run workflow** from the default branch with the PR number, full head SHA and platform shown in the comment. It builds on demand, verifies the resulting runtime and publishes the preview. The workflow must exist on the default branch for manual dispatch.

## Device acceptance for PR previews

- Install one compatible development build on iOS and Android. Open two different PR codes, push a new revision, and scan the refreshed comment. Change only one platform's native configuration and verify that the other platform still receives a preview.
- Open a file in Run review and choose **Read full screen**. Compare the paginated reader with the full-screen reader on the same 5,000+ line patch. Record time from tap to readable content, time to reach the last change and peak process memory (including the WebView process). Exercise old/deleted and new/added line numbers, omitted lines, renamed files, cached offline content and the truncated approval prompt. Close the reader and check the selected file and pending review comments.
- On an internal iOS device build, start lock-screen tracking from an active Run. Lock the phone, open the Run from the activity, and switch to another Run. Only the latest tracked Run should appear. Status and last-sync time come from the most recent foreground refresh. The system timer advances while locked. Finish a Run while locked and reopen the app to verify dismissal. Test sign-out, revoked access and Dynamic Island on a supported phone.
