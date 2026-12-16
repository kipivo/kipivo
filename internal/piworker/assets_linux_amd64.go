//go:build !pi_slim

package piworker

import "embed"

//go:embed assets/linux-amd64
var assets embed.FS
