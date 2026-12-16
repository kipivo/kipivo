//go:build pi_slim

package piworker

import "embed"

//go:embed build/slim/linux-amd64/worker
var assets embed.FS
