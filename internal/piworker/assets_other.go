//go:build (!linux && !darwin) || (!arm64 && !amd64)

package piworker

import "embed"

var assets embed.FS
