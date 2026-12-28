package host

import "context"

// UndoWrites restores the latest write batch only when
// all file identities, access modes, metadata and bytes still match.
func (h *Host) UndoWrites(ctx context.Context, rev int, id string) (State, error) {
	return h.change(rev, func() error {
		if id == "" || h.lastWrite == nil || h.lastWrite.ID != id {
			return errGone
		}
		folder := h.space.folder
		if !folder.valid() {
			return errProject
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err := h.lastWrite.undo(folder); err != nil {
			return err
		}
		return nil
	})
}
