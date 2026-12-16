# Pi worker distribution

Build from the repository root with `bun run build:pi`. The desktop and CLI use the same target-specific Bun executable. Rebuild it after editing the worker or [protocol](protocol.json) before running Go tests directly. The Turbo tasks `desktop#test` and `desktop#build:web` share the uncached `//#build:pi` task. Direct MyGo builds also prepare the executable through `build:web`. For cross-builds, build each target first, for example `bun run build:pi linux-x64` for `GOOS=linux GOARCH=amd64`.

- MyGo selects `apps/desktop/resources/<platform>/Helpers/pi-worker`. macOS places it in `Contents/Resources` and signs it with the app. Linux installs the `Helpers` folder beside the program. Keep these files together. A missing packaged helper fails locally.
- The [CLI entry point](../../apps/cli/main.go) selects the embedded copy from `assets/<platform>/build/worker`. This is the only executable that links the worker into its Go binary. The CLI verifies its cached copy on startup.
- Source builds use the local compiled target when present and can fall back to Bun with the pinned dependencies. Generated binaries stay out of Git.

## Measuring startup

Run `bun run build:pi`, then `go test -run '^$' -bench '^BenchmarkWorkerStartup$' -benchtime=25x ./internal/piworker`. The benchmark measures the interval from opening a session through Pi's first model request, including a health check on handoff. It excludes background preparation, model latency and shutdown. Use fixed iteration counts because each sample starts a separate process. For the CLI, run `bun run build:cli` and pipe a short test string to `./dist/kipivo pi -fixture -web=false` twice in a temporary home directory.

### Local comparison on macOS arm64

Both builds used Kipivo 0.1.23, Bun 1.4.5, Go 1.27.5 and local ad hoc signing. The baseline included the protocol 3 and cancellation fixes. Sizes are logical file bytes in MiB. The desktop cache row counts one newly created worker on a clean installation. Existing CLI caches remain untouched.

| Artifact                      | Embedded desktop | Separate helper |
| ----------------------------- | ---------------: | --------------: |
| Desktop Go executable         |          124.222 |          37.616 |
| Complete app                  |          124.447 |         124.272 |
| DMG                           |           37.309 |          37.233 |
| App plus desktop worker cache |          210.878 |         124.272 |
| Standalone CLI                |          125.010 |         125.027 |

Times below are medians in milliseconds. Each sample used a temporary home and offline fixtures. OS file caches were left intact.

| Interval                                               | Samples per version | Embedded desktop | Separate helper |
| ------------------------------------------------------ | ------------------: | ---------------: | --------------: |
| Process launch to first visible main window            |                   7 |           1561.4 |           458.0 |
| Pi first model request, new host and empty cache       |                  25 |            823.6 |            18.1 |
| Pi first model request, host restarted with same cache |                  25 |             90.4 |            18.2 |
| New Pi session in the same host                        |                  50 |             21.2 |            20.9 |
| Pi with a ready standby                                |                  25 |                — |             1.9 |
| CLI offline fixture, empty cache                       |                  25 |            910.2 |           854.1 |
| CLI offline fixture, existing cache                    |                  25 |            133.0 |           125.2 |

Window runs alternated the two packaged apps. Measurement stopped when the OS reported a visible main window, before login or page interaction. For Pi, the same small Go probe was linked with each version of this package using `-trimpath -ldflags="-s -w"`. The probe used the original embedded executable or the built app's signed helper. It opened two sessions per process and required a valid first model request followed by a clean completion. The standby test allowed 250 ms for background preparation and verified that both readiness probes had run. A hit shifts the process launch earlier. The CLI retains the same extraction path, so variation in its timings should be treated as measurement noise.

An idle signed helper used 21.9 MiB RSS at the median of five fresh launches, sampled 250 ms after readiness. RSS includes shared pages. The local desktop workspace keeps at most one idle helper for up to a minute.
