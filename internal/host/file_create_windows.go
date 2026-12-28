package host

import (
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Use a single-component name relative to the pinned parent on both sides.
// FileRenameInformation with ReplaceIfExists = FALSE also works without
// hard links. Never fall back to an absolute path or a replacing move.
func renameExclusive(dir *os.File, from, to string) error {
	name, err := windows.NewNTUnicodeString(from)
	if err != nil {
		return err
	}
	target, err := windows.UTF16FromString(to)
	if err != nil {
		return err
	}
	var rename struct {
		replace uint32
		root    windows.Handle
		length  uint32
		name    [windows.MAX_PATH]uint16
	}
	if len(target) > len(rename.name) {
		return windows.ERROR_FILENAME_EXCED_RANGE
	}
	parent := windows.Handle(dir.Fd())
	attr := windows.OBJECT_ATTRIBUTES{RootDirectory: parent, ObjectName: name, Attributes: windows.OBJ_DONT_REPARSE}
	attr.Length = uint32(unsafe.Sizeof(attr))
	var h windows.Handle
	var io windows.IO_STATUS_BLOCK
	err = windows.NtCreateFile(&h, windows.DELETE|windows.SYNCHRONIZE, &attr, &io, nil, 0,
		windows.FILE_SHARE_DELETE|windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, windows.FILE_OPEN,
		windows.FILE_OPEN_REPARSE_POINT|windows.FILE_SYNCHRONOUS_IO_NONALERT|windows.FILE_NON_DIRECTORY_FILE, 0, 0)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(h)
	rename.root = parent
	rename.length = uint32(len(target)-1) * 2
	copy(rename.name[:], target)
	size := uint32(unsafe.Offsetof(rename.name)) + rename.length
	err = windows.NtSetInformationFile(h, &io, (*byte)(unsafe.Pointer(&rename)), size, windows.FileRenameInformation)
	if status, ok := err.(windows.NTStatus); ok {
		return status.Errno()
	}
	return err
}
