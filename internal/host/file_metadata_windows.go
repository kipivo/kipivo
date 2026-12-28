package host

import (
	"fmt"
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

// FILE_BASIC_INFO is 40 bytes, including the trailing alignment padding.
type fileBasicInfo struct {
	times      [4]int64
	attributes uint32
	_          uint32
}

func fileAttributes(handle windows.Handle) (uint32, error) {
	var basic fileBasicInfo
	if err := windows.GetFileInformationByHandleEx(handle, windows.FileBasicInfo, (*byte)(unsafe.Pointer(&basic)), uint32(unsafe.Sizeof(basic))); err != nil {
		return 0, fmt.Errorf("read file attributes: %w", err)
	}
	return basic.attributes, nil
}

// A new file inherits the parent ACL. Require an exact owner, group and DACL
// match before publishing it. Never include the descriptor in errors.
func fileSecurity(handle windows.Handle) (string, error) {
	sd, err := windows.GetSecurityInfo(handle, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.GROUP_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		if volumeLacks(handle, windows.FILE_PERSISTENT_ACLS) {
			return "", nil
		}
		return "", fmt.Errorf("read file security: %w", err)
	}
	security := sd.String()
	if security == "" {
		return "", fmt.Errorf("encode file security: %w", errFileMetadata)
	}
	return security, nil
}

func checkFileStreams(handle windows.Handle) error {
	// FILE_STREAM_INFO requires an aligned buffer. A second entry, an
	// oversized result or any name other than the unnamed stream is unsafe.
	var stream struct {
		next, nameBytes uint32
		size, allocated int64
		name            [256]uint16
	}
	err := windows.GetFileInformationByHandleEx(handle, windows.FileStreamInfo, (*byte)(unsafe.Pointer(&stream)), uint32(unsafe.Sizeof(stream)))
	if err != nil {
		if err == windows.ERROR_HANDLE_EOF || volumeLacks(handle, windows.FILE_NAMED_STREAMS) {
			return nil
		}
		return fmt.Errorf("enumerate file streams: %w", err)
	}
	const unnamed = "::$DATA"
	if stream.next != 0 || stream.nameBytes != uint32(2*len(unnamed)) || windows.UTF16ToString(stream.name[:len(unnamed)]) != unnamed {
		return fmt.Errorf("unexpected file streams (additional=%t, name bytes=%d): %w", stream.next != 0, stream.nameBytes, errFileMetadata)
	}
	return nil
}

const noIndex = windows.FILE_ATTRIBUTE_NOT_CONTENT_INDEXED

func copyIndexing(handle windows.Handle, attrs uint32) error {
	current, err := fileAttributes(handle)
	if err != nil || current&noIndex == attrs&noIndex {
		return err
	}
	// Leave timestamps untouched. NORMAL is only valid on its own.
	basic := fileBasicInfo{attributes: current&^(noIndex|windows.FILE_ATTRIBUTE_NORMAL) | attrs&noIndex}
	if basic.attributes == 0 {
		basic.attributes = windows.FILE_ATTRIBUTE_NORMAL
	}
	if err := windows.SetFileInformationByHandle(handle, windows.FileBasicInfo, (*byte)(unsafe.Pointer(&basic)), uint32(unsafe.Sizeof(basic))); err != nil {
		return fmt.Errorf("write indexing attribute: %w", err)
	}
	return nil
}

func transferMetadata(src *os.File, _ os.FileInfo, dst *os.File) (string, error) {
	handle := windows.Handle(src.Fd())
	attrs, err := fileAttributes(handle)
	if err != nil {
		return "", err
	}
	// A read-only temporary file could neither replace the target nor be
	// removed on failure. Reject unsupported attributes before any writes.
	if attrs & ^uint32(windows.FILE_ATTRIBUTE_NORMAL|windows.FILE_ATTRIBUTE_ARCHIVE|noIndex) != 0 {
		return "", fmt.Errorf("unsupported file attributes %#x: %w", attrs, errFileMetadata)
	}
	security, err := fileSecurity(handle)
	if err != nil {
		return "", err
	}
	if err := checkFileStreams(handle); err != nil {
		return "", err
	}
	if dst != nil {
		if err := copyIndexing(windows.Handle(dst.Fd()), attrs); err != nil {
			return "", err
		}
	}
	if attrs&noIndex != 0 {
		security += "\x00not-indexed"
	}
	return fingerprint([]byte(security)), nil
}

// Some volumes (including FAT) have no streams or persistent ACLs. A failed
// probe alone must not suppress a security check on a capable filesystem.
func volumeLacks(file windows.Handle, feature uint32) bool {
	var flags uint32
	return windows.GetVolumeInformationByHandle(file, nil, 0, nil, nil, &flags, nil, 0) == nil && flags&feature == 0
}
