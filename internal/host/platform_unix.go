//go:build darwin || linux

package host

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
)

const exeSuffix = ""

func openPrivate(path string) (*os.File, error) {
	return os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
}
func singleLink(_ *os.File, i os.FileInfo) bool   { return i.Sys().(*syscall.Stat_t).Nlink == 1 }
func unlinkedFile(_ *os.File, i os.FileInfo) bool { return i.Sys().(*syscall.Stat_t).Nlink == 0 }
func privateFile(f *os.File, i os.FileInfo) bool {
	return i.Mode().Perm()&0077 == 0 && singleLink(f, i) && i.Sys().(*syscall.Stat_t).Uid == uint32(os.Geteuid())
}
func openProjectFile(root *os.Root, name string) (*os.File, error) {
	return root.OpenFile(name, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
}

// Lstat already carries the link count. Directory discovery must not open
// every file in a project just to determine whether its name is safe to show.
func isSingleFile(_ *os.Root, _ string, info os.FileInfo) bool {
	return info.Mode().IsRegular() && singleLink(nil, info)
}

func groupProcess(cmd *exec.Cmd) { cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true} }
func killGroup(p *os.Process) error {
	err := syscall.Kill(-p.Pid, syscall.SIGKILL)
	if err == syscall.ESRCH {
		return os.ErrProcessDone
	}
	return err
}
func detach(cmd *exec.Cmd) { cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true} }
func ensureProfile(path string) error {
	if !filepath.IsAbs(path) {
		return errConfig
	}
	for _, dir := range []string{filepath.Dir(path), path} {
		if err := ensureSubdir(dir); err != nil {
			return err
		}
	}
	return nil
}

func ensureSubdir(dir string) error {
	if !filepath.IsAbs(dir) {
		return errConfig
	}
	if err := os.Mkdir(dir, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return errConfig
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0077 != 0 || info.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) {
		return errConfig
	}
	return nil
}

func executable(path string) bool {
	if !filepath.IsAbs(path) {
		return false
	}
	info, err := os.Lstat(path)
	return err == nil && info.Mode().IsRegular() && info.Mode().Perm()&0111 != 0
}

func lockProfileFile(path string, options lockOptions) (func(), error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, errStore
	}
	flags := syscall.LOCK_EX
	if options.shared {
		flags = syscall.LOCK_SH
	}
	if !options.wait {
		flags |= syscall.LOCK_NB
	}
	if err = syscall.Flock(int(f.Fd()), flags); err != nil {
		f.Close()
		if !errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, errStore
		}
		return nil, errBusy
	}
	return func() { _ = f.Close() }, nil
}
