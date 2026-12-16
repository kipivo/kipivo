//go:build pi_slim

package piworker

import "runtime"

const workerPath = "build/slim/" + runtime.GOOS + "-" + runtime.GOARCH + "/worker"
const allowSourceFallback = false
