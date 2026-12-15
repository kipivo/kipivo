package account

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/google/uuid"
	"kipivo.local/desktop/internal/apperr"
)

// SyncOpKind distinguishes an explicit theme write from a cloud deletion tombstone.
type SyncOpKind string

const (
	SyncOpPut    SyncOpKind = "put"
	SyncOpDelete SyncOpKind = "delete"
)

// QueuedSyncOp is one non-sensitive preference mutation with a stable operation ID.
type QueuedSyncOp struct {
	OperationID      string     `json:"operationId"`
	AccountID        string     `json:"accountId"`
	Kind             SyncOpKind `json:"kind"`
	Theme            string     `json:"theme,omitempty"`
	ExpectedRevision int        `json:"expectedRevision"`
	CreatedAt        time.Time  `json:"createdAt"`
}

// SyncConflict presents both the local pending intent and the server's confirmed state.
type SyncConflict struct {
	LocalOp     QueuedSyncOp      `json:"localOp"`
	ServerState SyncedPreferences `json:"serverState"`
}

// FlushResult summarizes one replay attempt of an account's offline sync queue.
type FlushResult struct {
	Applied   int               `json:"applied"`
	Remaining int               `json:"remaining"`
	Confirmed SyncedPreferences `json:"confirmed"`
	Conflict  *SyncConflict     `json:"conflict,omitempty"`
}

// OfflineSyncQueue persists per-account non-sensitive preference operations on disk
// with stable operation IDs and never stores conversations, files, keys, or tool grants.
type OfflineSyncQueue struct {
	flushMu sync.Mutex
	mu      sync.Mutex
	path    string
	ops     []QueuedSyncOp
}

// OpenOfflineSyncQueue loads or initializes the profile's preference sync queue.
func OpenOfflineSyncQueue(profileDir string) (*OfflineSyncQueue, error) {
	path := filepath.Join(profileDir, "pref_sync_queue.json")
	q := &OfflineSyncQueue{path: path}
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return q, nil
		}
		return nil, err
	}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &q.ops); err != nil {
			return nil, err
		}
	}
	return q, nil
}

func (q *OfflineSyncQueue) persistLocked() error {
	if err := os.MkdirAll(filepath.Dir(q.path), 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(q.ops, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(q.path), ".preferences-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), q.path)
}

// Pending returns a copy of queued operations for accountID.
func (q *OfflineSyncQueue) Pending(accountID string) []QueuedSyncOp {
	q.mu.Lock()
	defer q.mu.Unlock()
	var out []QueuedSyncOp
	for _, op := range q.ops {
		if op.AccountID == accountID {
			out = append(out, op)
		}
	}
	return out
}

// EnqueuePut appends one non-sensitive theme update with a stable operation ID.
func (q *OfflineSyncQueue) EnqueuePut(accountID, theme string, expectedRevision int) (QueuedSyncOp, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	op := QueuedSyncOp{
		OperationID:      "op_" + uuid.NewString(),
		AccountID:        accountID,
		Kind:             SyncOpPut,
		Theme:            theme,
		ExpectedRevision: expectedRevision,
		CreatedAt:        time.Now().UTC(),
	}
	q.ops = append(q.ops, op)
	if err := q.persistLocked(); err != nil {
		q.ops = q.ops[:len(q.ops)-1]
		return QueuedSyncOp{}, err
	}
	return op, nil
}

// EnqueueDelete appends one cloud preference deletion with a stable operation ID.
func (q *OfflineSyncQueue) EnqueueDelete(accountID string, expectedRevision int) (QueuedSyncOp, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	op := QueuedSyncOp{
		OperationID:      "op_" + uuid.NewString(),
		AccountID:        accountID,
		Kind:             SyncOpDelete,
		ExpectedRevision: expectedRevision,
		CreatedAt:        time.Now().UTC(),
	}
	q.ops = append(q.ops, op)
	if err := q.persistLocked(); err != nil {
		q.ops = q.ops[:len(q.ops)-1]
		return QueuedSyncOp{}, err
	}
	return op, nil
}

// Flush replays queued operations strictly for accountID, stopping on conflict to present
// both versions rather than silently overwriting either side.
func (q *OfflineSyncQueue) Flush(ctx context.Context, client *Client, baseURL, accountID string) (FlushResult, error) {
	q.flushMu.Lock()
	defer q.flushMu.Unlock()
	var res FlushResult
	for {
		q.mu.Lock()
		idx := -1
		for i, op := range q.ops {
			if op.AccountID == accountID {
				idx = i
				break
			}
		}
		if idx < 0 {
			q.mu.Unlock()
			return res, nil
		}
		op := q.ops[idx]
		q.mu.Unlock()

		var (
			updated SyncedPreferences
			err     error
		)
		switch op.Kind {
		case SyncOpPut:
			updated, err = client.PutSyncedPreferences(ctx, UpdateSyncedPreferencesInput{
				BaseURL:          baseURL,
				Theme:            op.Theme,
				ExpectedRevision: op.ExpectedRevision,
			})
		case SyncOpDelete:
			updated, err = client.DeleteSyncedPreferences(ctx, DeleteSyncedPreferencesInput{
				BaseURL:          baseURL,
				ExpectedRevision: op.ExpectedRevision,
			})
		default:
			err = apperr.New(apperr.CodeUnsupportedCapability, "sync.unknown_op")
		}

		if err != nil {
			var ae *apperr.Error
			if errors.As(err, &ae) && ae.Code == apperr.CodeStaleSelection {
				serverState, fetchErr := client.GetSyncedPreferences(ctx, baseURL)
				if fetchErr != nil {
					return res, fetchErr
				}
				// An acknowledgment may have been lost after a committed operation.
				if serverState.Revision == op.ExpectedRevision+1 && ((op.Kind == SyncOpDelete && !serverState.Synced) || (op.Kind == SyncOpPut && serverState.Synced && serverState.Theme == op.Theme)) {
					if err := q.ResolveConflictKeepServer(accountID, op.OperationID); err != nil {
						return res, err
					}
					res.Applied++
					res.Confirmed = serverState
					continue
				}
				res.Confirmed = serverState
				res.Conflict = &SyncConflict{
					LocalOp:     op,
					ServerState: serverState,
				}
				res.Remaining = len(q.Pending(accountID))
				return res, nil
			}
			res.Remaining = len(q.Pending(accountID))
			return res, err
		}

		if err := q.ResolveConflictKeepServer(accountID, op.OperationID); err != nil {
			return res, err
		}

		res.Applied++
		res.Confirmed = updated
	}
}

// ResolveConflictKeepServer drops the conflicting local op so the profile adopts server state.
func (q *OfflineSyncQueue) ResolveConflictKeepServer(accountID, operationID string) error {
	q.mu.Lock()
	defer q.mu.Unlock()
	for _, op := range q.ops {
		if op.AccountID == accountID && op.OperationID == operationID {
			before := slices.Clone(q.ops)
			q.removeByIDLocked(operationID)
			if err := q.persistLocked(); err != nil {
				q.ops = before
				return err
			}
			return nil
		}
	}
	return nil
}

// ResolveConflictApplyLocal rebases the conflicting local op onto serverRevision and flushes it.
func (q *OfflineSyncQueue) ResolveConflictApplyLocal(ctx context.Context, client *Client, baseURL, accountID, operationID string, serverRevision int) (FlushResult, error) {
	q.mu.Lock()
	for i := range q.ops {
		if q.ops[i].AccountID == accountID && q.ops[i].OperationID == operationID {
			previous := q.ops[i].ExpectedRevision
			q.ops[i].ExpectedRevision = serverRevision
			if err := q.persistLocked(); err != nil {
				q.ops[i].ExpectedRevision = previous
				q.mu.Unlock()
				return FlushResult{}, err
			}
			q.mu.Unlock()
			return q.Flush(ctx, client, baseURL, accountID)
		}
	}
	q.mu.Unlock()
	return FlushResult{}, apperr.New(apperr.CodeStaleSelection, "sync.unknown_operation")
}

func (q *OfflineSyncQueue) removeByIDLocked(operationID string) {
	next := q.ops[:0]
	for _, op := range q.ops {
		if op.OperationID != operationID {
			next = append(next, op)
		}
	}
	q.ops = next
}
