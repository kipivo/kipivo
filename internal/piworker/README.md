# Pi worker distribution

Build from the repository root with `bun run build:pi`. The desktop and CLI use the same target-specific Bun executable. Rebuild it after editing the worker or [protocol](protocol.json) before running Go tests directly. The Turbo tasks `desktop#test` and `desktop#build:web` share the uncached `//#build:pi` task. Direct MyGo builds also prepare the executable through `build:web`. For cross-builds, build each target first, for example `bun run build:pi linux-x64` for `GOOS=linux GOARCH=amd64`.

- MyGo selects `apps/desktop/resources/<platform>/Helpers/pi-worker`. macOS places it in `Contents/Resources` and signs it with the app. Linux installs the `Helpers` folder beside the program. Keep these files together. A missing packaged helper fails locally.
- The [CLI entry point](../../apps/cli/main.go) selects the embedded copy from `assets/<platform>/build/worker`. This is the only executable that links the worker into its Go binary. The CLI verifies its cached copy on startup.
- Source builds use the local compiled target when present and can fall back to Bun with the pinned dependencies. Generated binaries stay out of Git.

## Experimental Slim build

Standard uses the workspace Bun and remains the default, including cross-builds and release packaging. Slim uses `bun compile --trim --minify` on the host OS and architecture. It preserves function source, the worker protocol and the existing Go host. Both builds disable automatic dotenv and bunfig loading in the packaged worker.

| Command                    | Result                                                                       |
| -------------------------- | ---------------------------------------------------------------------------- |
| `bun run build:pi:slim`    | Native worker in `internal/piworker/build/slim/<platform>/worker`            |
| `bun run build:cli:slim`   | Self-contained `dist/kipivo-slim` with only the matching worker              |
| `bun run build:slim`       | MyGo desktop in `apps/desktop/build/slim/<platform>/`                        |
| `bun run package:mac:slim` | macOS app, verified DMG and SHA-256 file in that directory                   |
| `bun run test:slim`        | Rebuild the native worker, run offline Go tests and vet with `-tags=pi_slim` |

The first Slim build downloads the platform-specific `@oven/bun-*` package at `1.4.5-canary.20261215.1+835db4a` into a temporary project with install scripts disabled. Bun can reuse its package cache. To build offline with dependencies already installed, set `KIPIVO_SLIM_BUN` to the absolute path of that compiler. The build checks its full source revision and host architecture, then exercises the new executable before publishing it. An unavailable compiler, unsupported cross-target or failed smoke test stops the build. Standard is never substituted.

Slim stages a private MyGo resource tree. It shares the desktop bundle identifier and data locations with Standard, so use an isolated test home when launching the app. For repeated offline coverage after building, run

```sh
go test -race -tags=pi_slim -count=1 -timeout=240s ./...
go test -tags=pi_slim -count=20 -timeout=240s ./internal/piworker ./internal/extensions
```

The tests cover the 64-turn protocol limit, tool dispatch, standby handoff, cancellation, failure handling and plugin execution. A manual CI run with `test_slim` enabled also runs native Linux and macOS tests and packaging. The regular artifact upload still selects Standard. The optional checks use local fixtures and do not call a live provider.

## Measuring startup

Run `bun run build:pi`, then `go test -run '^$' -bench '^BenchmarkWorkerStartup$' -benchtime=25x ./internal/piworker`. The benchmark measures the interval from opening a session through Pi's first model request, including a health check on handoff. It excludes background preparation, model latency and shutdown. Use fixed iteration counts because each sample starts a separate process. For the CLI, run `bun run build:cli` and pipe a short test string to `./dist/kipivo pi -fixture -web=false` twice in a temporary home directory.

### Standard and Slim on macOS arm64

Kipivo 0.1.23, Go 1.27.5, Apple M5 Pro, local ad hoc signing. Standard used Bun 1.4.5 and Slim used the preview pinned above. Sizes count logical bytes.

| Measurement                | Standard |  Slim |
| -------------------------- | -------: | ----: |
| Packaged Pi worker (MiB)   |    86.43 | 55.21 |
| Complete app (MiB)         |   124.27 | 93.05 |
| DMG (MiB)                  |    37.23 | 26.83 |
| Standalone CLI (MiB)       |   125.03 | 93.56 |
| Worker startup median (ms) |    19.41 | 14.65 |
| Worker startup p95 (ms)    |    23.16 | 18.45 |

Each of 500 pairs launched the two packaged helpers in alternating order with OS caches intact. Timing started before spawning a new process and ended at its first model request for a one-turn offline fixture. All 1,000 runs returned a valid completion and exited cleanly. The measurements exclude the desktop window, standby, network and inference.

The worker, agent, CLI, skills and extension tests also passed on Linux arm64 and on macOS x64 under Rosetta. The preview compiler crashed during Linux x64 compilation under QEMU, including with the baseline compiler. The [native Linux x64 job](https://github.com/kipivo/kipivo/actions/runs/49776142862/job/153347180595) passed Slim compilation, Go tests, packaging and the packaged helper check.

### Earlier desktop packaging comparison on macOS arm64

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
