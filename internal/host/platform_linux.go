package host

import (
	"encoding/json"
	"path/filepath"
	"syscall"

	"golang.org/x/sys/unix"
)

// No Seatbelt equivalent is shipped on Linux. Never substitute an unconfined shell.
const sandboxAvailable = false

func hostBinary(dir string) string    { return filepath.Join(dir, "kipivo") }
func serviceTarget(app string) string { return hostBinary(app) }
func serviceEnv(root string) []string {
	return []string{"HOME=" + root, "PATH=/usr/bin:/bin", "LANG=C.UTF-8"}
}

func (i identity) keyFor(path string) string {
	if i.info == nil {
		return ""
	}
	st := i.info.Sys().(*syscall.Stat_t)
	// Birth time remains stable when a file in the project is edited. Filesystems
	// without STATX_BTIME still provide a stable device and inode pair.
	var birth unix.StatxTimestamp
	var info unix.Statx_t
	if unix.Statx(unix.AT_FDCWD, i.path, unix.AT_SYMLINK_NOFOLLOW, unix.STATX_BTIME|unix.STATX_INO, &info) == nil && info.Mask&unix.STATX_BTIME != 0 && info.Ino == st.Ino {
		birth = info.Btime
	}
	b, _ := json.Marshal([]any{path, st.Dev, st.Ino, birth})
	return fingerprint(b)
}
