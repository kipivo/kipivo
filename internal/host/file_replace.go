package host

import (
	"bytes"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
	"runtime"
)

var errFileMetadata = errors.New("FILE_METADATA")

// A digest alone cannot distinguish another file with the same bytes.
// Only identities and fingerprints survive a write, never raw file attributes.
type fileGuard struct {
	parent, file os.FileInfo
	metadata     string
	hash         string
}

func (g fileGuard) matches(other fileGuard) bool {
	return g.file != nil && other.file != nil &&
		os.SameFile(g.parent, other.parent) && os.SameFile(g.file, other.file) &&
		g.file.Mode() == other.file.Mode() && g.metadata == other.metadata && g.hash == other.hash
}

// Read metadata through a pinned descriptor, optionally carrying supported
// attributes over to a private temporary file. No path-based metadata writes.
func guardFile(parent *os.Root, name string, info os.FileInfo, content []byte, copyTo *os.File) (fileGuard, error) {
	dir, err := parent.Stat(".")
	if err != nil {
		return fileGuard{}, errConflict
	}
	if info == nil {
		return fileGuard{parent: dir}, nil
	}
	f, err := openProjectFile(parent, filepath.Base(name))
	if err != nil {
		return fileGuard{}, errConflict
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !opened.Mode().IsRegular() || !singleLink(f, opened) || !os.SameFile(info, opened) || info.Mode() != opened.Mode() {
		return fileGuard{}, errConflict
	}
	metadata, err := transferMetadata(f, opened, copyTo)
	if err != nil {
		return fileGuard{}, errFileMetadata
	}
	return fileGuard{parent: dir, file: opened, metadata: metadata, hash: fingerprint(content)}, nil
}

func (g fileGuard) check(parent *os.Root, name string) error {
	data, info, exists, err := readWritable(parent, name)
	if err != nil || exists != (g.file != nil) {
		return errConflict
	}
	now, err := guardFile(parent, name, info, data, nil)
	if err != nil || !os.SameFile(g.parent, now.parent) || exists && !g.matches(now) {
		return errConflict
	}
	return nil
}

type replacement struct {
	temp          string
	before, after fileGuard
}

// Build and verify the new inode before publishing it. A failure to preserve
// metadata leaves the original in place. The caller owns temporary-file cleanup.
func prepareReplacement(parent *os.Root, name string, info os.FileInfo, before, after []byte) (replacement, error) {
	temp := ".kipivo-review-" + rand.Text()
	out, err := parent.OpenFile(temp, os.O_EXCL|os.O_RDWR|os.O_CREATE, 0600)
	if err != nil {
		return replacement{}, errFile
	}
	ok := false
	defer func() {
		if !ok {
			out.Close()
			_ = parent.Remove(temp)
		}
	}()
	if _, err = out.Write(after); err != nil {
		return replacement{}, errFile
	}
	old, err := guardFile(parent, name, info, before, out)
	if err != nil {
		return replacement{}, err
	}
	if info != nil {
		if err = out.Chmod(info.Mode().Perm()); err != nil {
			return replacement{}, errFileMetadata
		}
	}
	if err = out.Sync(); err != nil {
		return replacement{}, errFile
	}
	written, err := out.Stat()
	if err != nil || !singleLink(out, written) {
		return replacement{}, errConflict
	}
	metadata, err := transferMetadata(out, written, nil)
	if err != nil || info != nil && (written.Mode() != info.Mode() || metadata != old.metadata) {
		return replacement{}, errFileMetadata
	}
	if err = out.Close(); err != nil {
		return replacement{}, errFile
	}
	ok = true
	return replacement{temp: temp, before: old, after: fileGuard{parent: old.parent, file: written, metadata: metadata, hash: fingerprint(after)}}, nil
}

// Capture the staged identity at defer time. A fallback create may publish a
// different inode, and another process may already have reused the temp name.
func (p replacement) discard(parent *os.Root) {
	if current, err := parent.Lstat(p.temp); err == nil && os.SameFile(p.after.file, current) {
		_ = parent.Remove(p.temp)
	}
}

func (p *replacement) publish(folder identity, parent *os.Root, name string) error {
	// macOS exFAT identifies a zero-length file by its directory entry.
	// Follow that exact descriptor across a rename instead of trusting a
	// fresh lookup of the destination to identify what we wrote.
	var empty *os.File
	if runtime.GOOS == "darwin" && p.after.file.Size() == 0 && p.before.file != nil {
		f, err := openProjectFile(parent, p.temp)
		if err != nil {
			return errConflict
		}
		defer f.Close()
		if info, err := f.Stat(); err != nil || !os.SameFile(info, p.after.file) {
			return errConflict
		}
		empty = f
	}
	if p.after.check(parent, p.temp) != nil || p.before.check(parent, name) != nil || !sameParent(folder, name, parent) {
		return errConflict
	}
	if p.before.file == nil {
		// Both operations publish the complete file without replacing a
		// concurrent creator. Some removable drives cannot create hard links.
		base := filepath.Base(name)
		dir, err := parent.Open(".")
		if err == nil {
			defer dir.Close()
			err = renameExclusive(dir, p.temp, base)
		}
		if err != nil && !errors.Is(err, os.ErrExist) {
			moveErr := err
			err = parent.Link(p.temp, base)
			if errors.Is(moveErr, errors.ErrUnsupported) && errors.Is(err, errors.ErrUnsupported) {
				return p.createExclusive(folder, parent, name)
			}
		}
		if errors.Is(err, os.ErrExist) {
			return errConflict
		}
		if err != nil {
			return errFile
		}
		return nil
	}
	if parent.Rename(p.temp, filepath.Base(name)) != nil {
		return errFile
	}
	if empty != nil {
		info, err := empty.Stat()
		if err != nil {
			return errFile
		}
		p.after.file = info
	}
	return nil
}

// A filesystem such as exFAT can lack both exclusive rename and hard links.
// Only a new file can use this path. Create once, never truncate or rename
// over a concurrent creator. Readers may observe the file before sync.
func (p *replacement) createExclusive(folder identity, parent *os.Root, name string) error {
	data, staged, err := readLocal(parent, p.temp)
	if err != nil || p.before.file != nil || !os.SameFile(staged, p.after.file) ||
		fingerprint(data) != p.after.hash || !sameParent(folder, name, parent) {
		return errConflict
	}
	base := filepath.Base(name)
	f, err := parent.OpenFile(base, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if errors.Is(err, os.ErrExist) {
		return errConflict
	}
	if err != nil {
		return errFile
	}
	n, writeErr := f.Write(data)
	syncErr := f.Sync()
	// A FAT-family driver can replace the synthetic identity of an empty
	// file when it allocates the first cluster. Pin the populated file.
	created, statErr := f.Stat()
	closeErr := f.Close()
	if statErr != nil {
		return errFile
	}
	if writeErr != nil || syncErr != nil || closeErr != nil {
		// Remove only our own unchanged partial write.
		if got, info, e := readLocal(parent, base); e == nil && os.SameFile(created, info) &&
			bytes.Equal(got, data[:n]) {
			_ = parent.Remove(base)
		}
		return errFile
	}
	guard, err := guardFile(parent, name, created, data, nil)
	if err != nil || guard.check(parent, name) != nil || !sameParent(folder, name, parent) {
		return errConflict
	}
	p.after = guard
	return nil
}
