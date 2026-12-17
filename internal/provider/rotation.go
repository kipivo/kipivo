package provider

import (
	"context"
	"errors"

	"github.com/google/uuid"
)

// CredentialRotation stages fresh references for one serialized settings
// update. Keep only references here. The active settings continue to resolve
// their own credentials until their SQLite write succeeds.
type CredentialRotation struct {
	store           CredentialStore
	staged, retired []string
}

func NewCredentialRotation(store CredentialStore) *CredentialRotation {
	return &CredentialRotation{store: store}
}

// Replace schedules the old reference for retirement. An empty value removes
// the key. The caller validates the namespace and the replacement policy.
func (r *CredentialRotation) Replace(ctx context.Context, namespace, oldRef, key string) (string, error) {
	var ref string
	if key != "" {
		ref = namespace + "/" + uuid.NewString()
		// A fresh reference belongs only to this attempt, even if the vault
		// writes it and loses the acknowledgement.
		r.staged = append(r.staged, ref)
		if err := r.store.Put(ctx, ref, key); err != nil {
			return "", err
		}
	}
	if oldRef != "" {
		r.retired = append(r.retired, oldRef)
	}
	return ref, nil
}

// Commit follows publication. Cleanup failure cannot roll back a reference
// already used by readers.
func (r *CredentialRotation) Commit(ctx context.Context) error {
	r.staged = nil
	return r.remove(ctx, r.retired)
}

func (r *CredentialRotation) Rollback(ctx context.Context) error {
	r.retired = nil
	return r.remove(ctx, r.staged)
}

func (r *CredentialRotation) remove(ctx context.Context, refs []string) error {
	ctx = context.WithoutCancel(ctx)
	var err error
	for _, ref := range refs {
		err = errors.Join(err, r.store.Delete(ctx, ref))
	}
	return err
}
