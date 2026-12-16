//go:build !pi_slim

package piworker

import "embed"

//go:embed assets/linux-arm64
var assets embed.FS
