package host

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

var errSaveCancelled = errors.New("SAVE_CANCELLED")

type FileEdit struct {
	Path    string `json:"path"`
	Version string `json:"version"`
	Text    string `json:"text"`
	Stamp   string `json:"stamp,omitempty"`
	Locale  string `json:"locale,omitempty"`
}

// Keep manual edits separate from the agent's write grants. Both preview
// and confirmation bind the complete before and after text to this directory.
func (edit FileEdit) review(folder identity) (Comparison, os.FileInfo, error) {
	switch strings.ToLower(filepath.Ext(edit.Path)) {
	case ".txt", ".md", ".markdown", ".csv":
	default:
		return Comparison{}, nil, errFile
	}
	if len(edit.Text) > maxView || !readable([]byte(edit.Text)) {
		return Comparison{}, nil, errFile
	}
	original, info, err := readProjectFile(folder, edit.Path)
	if err != nil || original.Version != edit.Version {
		return Comparison{}, nil, errConflict
	}
	if original.Text == edit.Text {
		return Comparison{}, nil, errInvalid
	}
	view, err := compare(edit.Path, []byte(original.Text), []byte(edit.Text))
	if err != nil {
		return Comparison{}, nil, err
	}
	view.Stamp = fingerprint([]byte("save\x00" + original.Version + "\x00" + edit.Text))
	return view, info, nil
}

func (h *Host) PreviewFile(rev int, edit FileEdit) (Comparison, error) {
	return readProject(h, rev, func(folder identity) (Comparison, error) {
		view, _, err := edit.review(folder)
		return view, err
	})
}

func (h *Host) SaveFile(ctx context.Context, rev int, edit FileEdit) (State, error) {
	return h.change(rev, func() error {
		folder := h.space.folder
		view, info, err := edit.review(folder)
		if err != nil {
			return err
		}
		if view.Stamp != edit.Stamp {
			return errConflict
		}
		if ctx.Err() != nil {
			return errGone
		}
		detail := fmt.Sprintf("%d → %d bytes", len(view.Before), len(view.After))
		if h.dialogs.Confirm == nil || !h.dialogs.Confirm(ctx, "apply", edit.Locale, filepath.Join(folder.path, edit.Path), detail) {
			return errSaveCancelled
		}
		if ctx.Err() != nil || !folder.valid() {
			return errGone
		}
		saved, err := replaceReviewed(folder, view, info)
		if err != nil {
			return err
		}
		change := WriteChange{Path: view.Path, Kind: "modified"}
		// Skip the two file headers, but count real lines starting with +++ or ---.
		_, body, _ := strings.Cut(view.Diff, "\n")
		_, body, _ = strings.Cut(body, "\n")
		for line := range strings.SplitSeq(body, "\n") {
			if strings.HasPrefix(line, "+") {
				change.Added++
			}
			if strings.HasPrefix(line, "-") {
				change.Removed++
			}
		}
		batch := newWriteBatch(folder)
		batch.Manual = true
		batch.record(writeSnapshot{change: change, before: []byte(view.Before), beforeExists: true, after: saved})
		h.lastWrite = batch
		return nil
	})
}
