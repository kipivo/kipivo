//go:build !pi_slim

package piworker

import "embed"

//go:embed assets/darwin-amd64
var assets embed.FS
