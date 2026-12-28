//go:build darwin || linux

package host

import (
	"crypto/sha256"
	"fmt"
	"os"
	"slices"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
)

// Metadata is untrusted. Bound both enumeration and total bytes even for
// resource forks. Reject an unsafe replacement rather than dropping fields.
const maxFileAttributes = 1 << 20

type attributePolicy uint8

const (
	verifyAttribute attributePolicy = iota // Never grant a security label to new content.
	copyAttribute
	systemAttribute // The OS derives this for each inode.
)

func transferMetadata(src *os.File, info os.FileInfo, dst *os.File) (string, error) {
	st := info.Sys().(*syscall.Stat_t)
	if info.Mode()&(os.ModeSetuid|os.ModeSetgid|os.ModeSticky) != 0 {
		return "", errFileMetadata
	}
	extra, err := platformSecurity(src, st, dst)
	if err != nil {
		return "", err
	}
	sum := sha256.New()
	fmt.Fprintf(sum, "%d:%d:%s\n", st.Uid, st.Gid, extra)
	fd := int(src.Fd())
	n, err := unix.Flistxattr(fd, nil)
	if err == unix.ENOTSUP {
		return string(sum.Sum(nil)), nil
	}
	if err != nil || n < 0 || n > 64<<10 {
		return "", errFileMetadata
	}
	if n == 0 {
		return string(sum.Sum(nil)), nil
	}
	names := make([]byte, n)
	if read, err := unix.Flistxattr(fd, names); err != nil || read != n || names[n-1] != 0 {
		return "", errFileMetadata
	}
	keys := strings.Split(string(names[:n-1]), "\x00")
	if len(keys) > 512 {
		return "", errFileMetadata
	}
	slices.Sort(keys)
	left := maxFileAttributes
	for _, key := range keys {
		policy := classifyAttribute(key)
		if policy == systemAttribute {
			continue
		}
		size, err := unix.Fgetxattr(fd, key, nil)
		if err != nil || size < 0 || size > left {
			return "", errFileMetadata
		}
		left -= size
		value := make([]byte, size)
		if got, err := unix.Fgetxattr(fd, key, value); err != nil || got != size {
			return "", errFileMetadata
		}
		if dst != nil && policy == copyAttribute {
			if err := unix.Fsetxattr(int(dst.Fd()), key, value, 0); err != nil {
				return "", errFileMetadata
			}
		}
		// Verify copied attributes and protected labels on the resulting file.
		fmt.Fprintf(sum, "%d:%s:%d:", len(key), key, size)
		sum.Write(value)
	}
	return string(sum.Sum(nil)), nil
}
