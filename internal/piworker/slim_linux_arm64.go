//go:build pi_slim

package piworker

import "embed"

//go:embed build/slim/linux-arm64/worker
var assets embed.FS
