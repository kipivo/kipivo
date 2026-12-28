package host

import (
	"encoding/json"
	"path/filepath"
	"syscall"
)

const sandboxAvailable = true

func hostBinary(dir string) string { return filepath.Join(dir, "Contents", "MacOS", "Kipivo") }
func serviceEnv(root string) []string {
	return []string{"HOME=" + root, "PATH=/usr/bin:/bin", "CFFIXED_USER_HOME=" + root}
}
func (i identity) keyFor(path string) string {
	if i.info == nil {
		return ""
	}
	st := i.info.Sys().(*syscall.Stat_t)
	b, _ := json.Marshal([]any{path, st.Dev, st.Ino, st.Birthtimespec})
	return fingerprint(b)
}

func serviceTarget(app string) string { return hostBinary(filepath.Dir(app)) }
