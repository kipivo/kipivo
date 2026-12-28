package host

import (
	"fmt"
	"os"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
)

func platformSecurity(_ *os.File, st *syscall.Stat_t, dst *os.File) (string, error) {
	// Preserve Finder visibility and backup preferences using pure x/sys/unix
	// without purego/CGo bindings.
	const userFlags = unix.UF_HIDDEN | unix.UF_NODUMP
	if dst != nil && st.Flags&userFlags != 0 {
		var dest unix.Stat_t
		fd := int(dst.Fd())
		if unix.Fstat(fd, &dest) != nil {
			return "", errFileMetadata
		}
		flags := dest.Flags&^userFlags | st.Flags&userFlags
		if flags != dest.Flags && unix.Fchflags(fd, int(flags)) != nil {
			return "", errFileMetadata
		}
	}
	return fmt.Sprintf("%d", st.Flags&^unix.UF_COMPRESSED), nil
}

func classifyAttribute(key string) attributePolicy {
	switch key {
	case "com.apple.macl", "com.apple.provenance", "com.apple.decmpfs":
		// The OS owns per-inode access grants, provenance and compressed data.
		// Never transplant them onto a different file.
		return systemAttribute
	}
	if strings.HasPrefix(key, "com.apple.system.") {
		return verifyAttribute
	}
	// Includes com.apple.quarantine, Finder tags and resource forks.
	return copyAttribute
}
