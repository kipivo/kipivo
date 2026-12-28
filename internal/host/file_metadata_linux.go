package host

import (
	"os"
	"strings"
	"syscall"
)

func platformSecurity(_ *os.File, _ *syscall.Stat_t, _ *os.File) (string, error) { return "", nil }

// Security labels, ACLs and file capabilities must never be synthesized.
func classifyAttribute(key string) attributePolicy {
	if strings.HasPrefix(key, "user.") {
		return copyAttribute
	}
	return verifyAttribute
}
