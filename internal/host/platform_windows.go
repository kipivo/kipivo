package host

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

const exeSuffix = ".exe"

// kipivo-core exec uses macOS Seatbelt. Never fall back to an unrestricted shell.
const sandboxAvailable = false

func hostBinary(dir string) string    { return filepath.Join(dir, "Kipivo.exe") }
func serviceTarget(app string) string { return hostBinary(app) }
func serviceEnv(root string) []string {
	return []string{"HOME=" + root, "USERPROFILE=" + root, "TEMP=" + root, "TMP=" + root}
}
func executable(path string) bool {
	if !filepath.IsAbs(path) || !strings.EqualFold(filepath.Ext(path), exeSuffix) {
		return false
	}
	info, err := os.Lstat(path)
	return err == nil && info.Mode().IsRegular()
}
func groupProcess(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NEW_PROCESS_GROUP | windows.CREATE_NO_WINDOW}
}
func detach(cmd *exec.Cmd) { groupProcess(cmd) }
func killGroup(p *os.Process) error {
	if dir, err := windows.GetSystemDirectory(); err == nil {
		cmd := exec.Command(filepath.Join(dir, "taskkill.exe"), "/PID", strconv.Itoa(p.Pid), "/T", "/F")
		groupProcess(cmd)
		if cmd.Run() == nil {
			return nil
		}
	}
	return p.Kill()
}

// Create protected directories before any worker writes credentials. A
// pre-existing directory with a broader ACL is not a valid private profile.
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
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return errConfig
	}
	sid := user.User.Sid
	sd, err := windows.SecurityDescriptorFromString("O:" + sid.String() + "D:P(A;OICI;FA;;;" + sid.String() + ")")
	if err != nil {
		return errConfig
	}
	sa := windows.SecurityAttributes{SecurityDescriptor: sd}
	sa.Length = uint32(unsafe.Sizeof(sa))
	name, err := windows.UTF16PtrFromString(dir)
	if err != nil {
		return errConfig
	}
	if err := windows.CreateDirectory(name, &sa); err != nil && err != windows.ERROR_ALREADY_EXISTS {
		return errConfig
	}
	attrs, err := windows.GetFileAttributes(name)
	if err != nil || attrs&windows.FILE_ATTRIBUTE_DIRECTORY == 0 || attrs&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return errConfig
	}
	security, err := windows.GetNamedSecurityInfo(dir, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil || !privateACL(security, sid) {
		return errConfig
	}
	return nil
}

func privateACL(sd *windows.SECURITY_DESCRIPTOR, user *windows.SID) bool {
	owner, _, err := sd.Owner()
	if err != nil || (!owner.Equals(user) && !owner.IsWellKnown(windows.WinBuiltinAdministratorsSid)) {
		return false
	}
	acl, _, err := sd.DACL()
	if err != nil || acl == nil || acl.AceCount == 0 {
		return false
	}
	for idx := uint32(0); idx < uint32(acl.AceCount); idx++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if windows.GetAce(acl, idx, &ace) != nil || ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE {
			return false
		}
		sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
		if !sid.Equals(user) && !sid.IsWellKnown(windows.WinLocalSystemSid) && !sid.IsWellKnown(windows.WinBuiltinAdministratorsSid) {
			return false
		}
	}
	return true
}

func isSingleFile(root *os.Root, name string, info os.FileInfo) bool {
	if !info.Mode().IsRegular() {
		return false
	}
	f, err := openProjectFile(root, name)
	if err != nil {
		return false
	}
	defer f.Close()
	opened, err := f.Stat()
	return err == nil && os.SameFile(info, opened) && singleLink(f, opened)
}

func singleLink(f *os.File, _ os.FileInfo) bool {
	var st windows.ByHandleFileInformation
	return windows.GetFileInformationByHandle(windows.Handle(f.Fd()), &st) == nil && st.NumberOfLinks == 1 && st.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT == 0
}
func unlinkedFile(f *os.File, _ os.FileInfo) bool {
	var st windows.ByHandleFileInformation
	return windows.GetFileInformationByHandle(windows.Handle(f.Fd()), &st) == nil && st.NumberOfLinks == 0
}
func privateFile(f *os.File, info os.FileInfo) bool {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil || !singleLink(f, info) {
		return false
	}
	sd, err := windows.GetSecurityInfo(windows.Handle(f.Fd()), windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	return err == nil && privateACL(sd, user.User.Sid)
}
func openPrivate(path string) (*os.File, error) {
	return openProfileFile(path, windows.GENERIC_READ, windows.OPEN_EXISTING)
}
func openProfileFile(path string, access, creation uint32) (*os.File, error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	h, err := windows.CreateFile(name, access, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, creation, windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return nil, &os.PathError{Op: "open", Path: path, Err: err}
	}
	return os.NewFile(uintptr(h), path), nil
}
func openProjectFile(root *os.Root, name string) (*os.File, error) {
	before, err := root.Lstat(name)
	if err != nil || !before.Mode().IsRegular() {
		return nil, errFile
	}
	f, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	if after, err := f.Stat(); err != nil || !os.SameFile(before, after) {
		f.Close()
		return nil, errFile
	}
	return f, nil
}
func lockProfileFile(path string, options lockOptions) (func(), error) {
	f, err := openProfileFile(path, windows.GENERIC_READ|windows.GENERIC_WRITE, windows.OPEN_ALWAYS)
	if err != nil {
		return nil, errStore
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || !privateFile(f, info) {
		f.Close()
		return nil, errStore
	}
	flags := uint32(windows.LOCKFILE_EXCLUSIVE_LOCK)
	if options.shared {
		flags = 0
	}
	if !options.wait {
		flags |= windows.LOCKFILE_FAIL_IMMEDIATELY
	}
	if err := windows.LockFileEx(windows.Handle(f.Fd()), flags, 0, 1, 0, &windows.Overlapped{}); err != nil {
		f.Close()
		if err != windows.ERROR_LOCK_VIOLATION {
			return nil, errStore
		}
		return nil, errBusy
	}
	return func() { _ = f.Close() }, nil
}

func (i identity) keyFor(path string) string {
	if i.info == nil {
		return ""
	}
	f, err := os.Open(i.path)
	if err != nil {
		return ""
	}
	defer f.Close()
	var st windows.ByHandleFileInformation
	if info, err := f.Stat(); err != nil || !os.SameFile(info, i.info) || windows.GetFileInformationByHandle(windows.Handle(f.Fd()), &st) != nil {
		return ""
	}
	b, _ := json.Marshal([]any{path, st.VolumeSerialNumber, st.FileIndexHigh, st.FileIndexLow, st.CreationTime})
	return fingerprint(b)
}
