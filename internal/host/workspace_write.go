package host

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const maxAutoWriteBytes = 256 << 10

type WriteChange struct {
	Path    string `json:"path"`
	Kind    string `json:"kind"`
	Added   int    `json:"added,omitempty"`
	Removed int    `json:"removed,omitempty"`
}

// WriteBatch is the public summary of the latest automatic write or manual save.
// File contents stay in private in-memory snapshots and are never serialized.
type WriteBatch struct {
	ID     string        `json:"id"`
	Files  []WriteChange `json:"files"`
	Undone bool          `json:"undone"`
	Manual bool          `json:"manual,omitempty"`
	folder string
	items  []writeSnapshot
}

type writeSnapshot struct {
	change       WriteChange
	before       []byte
	beforeExists bool
	after        fileGuard
}

type writeRequest struct {
	Path    string   `json:"path"`
	Exists  bool     `json:"exists"`
	Hash    string   `json:"hash"`
	Content string   `json:"content"`
	Left    []uint32 `json:"left"`
	Right   []uint32 `json:"right"`
}

func newWriteBatch(folder identity) *WriteBatch {
	var raw [12]byte
	id := ""
	if _, err := rand.Read(raw[:]); err == nil {
		id = hex.EncodeToString(raw[:])
	} else {
		id = fingerprint([]byte(folder.key() + "\x00" + time.Now().UTC().String()))[:24]
	}
	return &WriteBatch{ID: id, Files: []WriteChange{}, folder: folder.key()}
}

func (b *WriteBatch) public() *WriteBatch {
	if b == nil {
		return nil
	}
	return &WriteBatch{ID: b.ID, Files: append([]WriteChange(nil), b.Files...), Undone: b.Undone, Manual: b.Manual}
}

func (b *WriteBatch) record(snapshot writeSnapshot) {
	for i := range b.items {
		if b.items[i].change.Path != snapshot.change.Path {
			continue
		}
		b.items[i].after = snapshot.after
		b.items[i].change.Added += snapshot.change.Added
		b.items[i].change.Removed += snapshot.change.Removed
		if b.items[i].beforeExists {
			b.items[i].change.Kind = snapshot.change.Kind
		} else {
			// A file created earlier in the same turn is still a created file,
			// even when a later tool call edits its contents.
			b.items[i].change.Kind = "created"
		}
		b.Files[i] = b.items[i].change
		return
	}
	b.items = append(b.items, snapshot)
	b.Files = append(b.Files, snapshot.change)
}

func parseWriteRequest(raw string) (writeRequest, []byte, error) {
	if len(raw) > 512<<10 {
		return writeRequest{}, nil, errInvalid
	}
	var req writeRequest
	if json.Unmarshal([]byte(raw), &req) != nil || !reviewable(req.Path) || len(req.Path) > maxReviewPath {
		return writeRequest{}, nil, errInvalid
	}
	if req.Exists {
		if len(req.Hash) != 64 || !isHex(req.Hash) {
			return writeRequest{}, nil, errInvalid
		}
	} else if req.Hash != "" {
		return writeRequest{}, nil, errInvalid
	}
	data, err := base64.StdEncoding.DecodeString(req.Content)
	if err != nil || len(data) > maxAutoWriteBytes || !readable(data) {
		return writeRequest{}, nil, errInvalid
	}
	if len(req.Left) > 1200 || len(req.Right) > 1200 {
		return writeRequest{}, nil, errInvalid
	}
	return req, data, nil
}

func isHex(value string) bool {
	for i := range value {
		if !strings.ContainsRune("0123456789abcdefABCDEF", rune(value[i])) {
			return false
		}
	}
	return true
}

func readWritable(root *os.Root, name string) ([]byte, os.FileInfo, bool, error) {
	info, err := root.Lstat(filepath.Base(name))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil, false, nil
	}
	if err != nil || !info.Mode().IsRegular() {
		return nil, nil, false, errFile
	}
	data, opened, err := readLocal(root, name)
	if err != nil {
		return nil, nil, false, err
	}
	if !os.SameFile(info, opened) {
		return nil, nil, false, errConflict
	}
	return data, opened, true, nil
}

func (t *tools) write(ctx context.Context, raw string) (string, []byte) {
	if !t.rights.write || !t.folder.valid() {
		return "denied", nil
	}
	req, after, err := parseWriteRequest(raw)
	if err != nil {
		return "invalid", nil
	}
	if ctx.Err() != nil {
		return "cancelled", nil
	}
	if t.checkTaskCheckout(ctx) != nil {
		return "changed", nil
	}
	if t.task != nil && !req.Exists && t.task.Outputs[req.Path] == "" && len(t.task.Outputs) >= maxTaskOutputs {
		return "denied", nil
	}
	parent, err := openParentWith(t.folder, req.Path, !req.Exists)
	if err != nil {
		if errors.Is(err, errProject) {
			return "failed", nil
		}
		return "invalid", nil
	}
	defer parent.Close()
	before, info, exists, err := readWritable(parent, req.Path)
	if err != nil {
		return "failed", nil
	}
	if exists != req.Exists || (exists && !strings.EqualFold(fingerprint(before), req.Hash)) {
		return "conflict", nil
	}
	next, err := prepareReplacement(parent, req.Path, info, before, after)
	if err != nil {
		if err == errConflict {
			return "conflict", nil
		}
		return "failed", nil
	}
	defer next.discard(parent)
	// Do not fold intervening edits, chmod or a replacement into the same undo.
	if t.writeBatch != nil {
		for _, previous := range t.writeBatch.items {
			if previous.change.Path == req.Path && !previous.after.matches(next.before) {
				return "conflict", nil
			}
		}
	}
	if ctx.Err() != nil {
		return "cancelled", nil
	}
	if t.checkTaskCheckout(ctx) != nil {
		return "changed", nil
	}
	if err := next.publish(t.folder, parent, req.Path); err != nil {
		if err == errConflict {
			return "conflict", nil
		}
		return "failed", nil
	}
	if t.task != nil && (!exists || t.task.Outputs[req.Path] != "") {
		if err := t.recordTaskOutput(req.Path, fingerprint(after)); err != nil {
			return "unrecorded", nil
		}
	}
	added, removed, counted := t.diff.Changes(req.Left, req.Right)
	change := WriteChange{Path: req.Path, Kind: "modified", Added: added, Removed: removed}
	if !exists {
		change.Kind = "created"
	}
	if t.writeBatch != nil {
		t.writeBatch.record(writeSnapshot{
			change: change, before: append([]byte(nil), before...), beforeExists: exists,
			after: next.after,
		})
	}
	if t.emit != nil && t.emit(Event{Type: "change", Text: req.Path, Added: added, Removed: removed, Counted: counted}) != nil {
		return "cancelled", nil
	}
	return "ok", nil
}

func restoreWrite(folder identity, item writeSnapshot) error {
	name := item.change.Path
	parent, err := openParent(folder, name)
	if err != nil {
		return errConflict
	}
	defer parent.Close()
	if !item.beforeExists {
		if item.after.check(parent, name) != nil || !sameParent(folder, name, parent) {
			return errConflict
		}
		if err := parent.Remove(filepath.Base(name)); err != nil {
			return errConflict
		}
		return nil
	}
	current, info, err := readLocal(parent, name)
	if err != nil {
		return errConflict
	}
	next, err := prepareReplacement(parent, name, info, current, item.before)
	if err != nil {
		return err
	}
	defer next.discard(parent)
	if !item.after.matches(next.before) {
		return errConflict
	}
	return next.publish(folder, parent, name)
}

func verifyWrite(folder identity, item writeSnapshot) error {
	parent, err := openParent(folder, item.change.Path)
	if err != nil {
		return errConflict
	}
	defer parent.Close()
	return item.after.check(parent, item.change.Path)
}

func (b *WriteBatch) undo(folder identity) error {
	if b == nil || b.Undone || b.folder != folder.key() {
		return errGone
	}
	// Validate the complete batch before changing any file. A conflict in one
	// path must never leave the other paths half-undone.
	for i := len(b.items) - 1; i >= 0; i-- {
		if err := verifyWrite(folder, b.items[i]); err != nil {
			return err
		}
	}
	for i := len(b.items) - 1; i >= 0; i-- {
		if err := restoreWrite(folder, b.items[i]); err != nil {
			return err
		}
	}
	b.Undone = true
	return nil
}
