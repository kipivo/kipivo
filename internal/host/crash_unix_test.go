//go:build unix

package host

import (
	"bufio"
	"errors"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestCrashChildCloseKillsGrandchildProcessGroup(t *testing.T) {
	c, err := launch(t.TempDir(), nil, "/bin/sh", "-c", "sleep 30 >/dev/null 2>&1 & echo $!; wait")
	if err != nil {
		t.Fatal(err)
	}
	defer c.close()

	line, err := bufio.NewReader(c.out).ReadString('\n')
	if err != nil {
		t.Fatalf("failed reading grandchild pid: %v", err)
	}
	pid, err := strconv.Atoi(strings.TrimSpace(line))
	if err != nil || pid <= 0 {
		t.Fatalf("invalid grandchild pid %q: %v", line, err)
	}

	// Closing must reap both the direct child and its background grandchild process group.
	c.close()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		err := syscall.Kill(pid, 0)
		if errors.Is(err, syscall.ESRCH) {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	_ = syscall.Kill(pid, syscall.SIGKILL)
	t.Fatalf("grandchild process %d survived child.close()", pid)
}
