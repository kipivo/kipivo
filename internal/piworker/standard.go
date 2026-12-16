//go:build !pi_slim

package piworker

import "runtime"

const workerPath = "assets/" + runtime.GOOS + "-" + runtime.GOARCH + "/build/worker"
const allowSourceFallback = true
