The desktop and CLI builds compile the pinned Bun + Pi worker into the ignored build directory here. Keep the executable out of Git.

The Turbo tasks `desktop#test` and `desktop#build:web` share one uncached `//#build:pi` dependency. Direct MyGo invocations run `build:web` without `TURBO_HASH`, so that script also prepares the worker when running outside Turbo. The live and browser test scripts explicitly build it before Go embeds the executable.

For standalone Go tests, run `bun run build:pi` after editing the worker. For a cross-build use the matching target, for example `bun run build:pi linux-x64` for `GOOS=linux GOARCH=amd64`.
