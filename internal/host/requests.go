package host

import (
	"encoding/json"
	"errors"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"
)

var (
	errRequestConflict  = errors.New("REQUEST_CONFLICT")
	errRequestPending   = errors.New("REQUEST_PENDING")
	errRequestKnown     = errors.New("REQUEST_RECORDED")
	errRequestUncertain = errors.New("REQUEST_UNCERTAIN")
	requestKey          = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{7,63}$`)
)

const (
	ownerReceipts = 256
	maxReceipts   = 2048
)

// Result IDs belong to the current account. Answers remain in the original
// task or conversation store. No prompts or credentials enter the ledger.
type Receipt struct {
	RequestID  string `json:"requestId"`
	Action     string `json:"action,omitempty"`
	State      string `json:"state"`
	ResourceID string `json:"resourceId,omitempty"`
	TaskStatus string `json:"taskStatus,omitempty"`
}
type savedReceipt struct {
	Receipt
	Owner, Digest string
	At            int64
}
type ticket struct {
	store taskStore
	savedReceipt
	release func()
}

func requestDigest(v any) string { b, _ := json.Marshal(v); return fingerprint(b) }
func (q *queue) receipt(owner, id string) *savedReceipt {
	for i := len(q.Receipts) - 1; i >= 0; i-- {
		p := &q.Receipts[i]
		if p.Owner == owner && p.RequestID == id {
			return p
		}
	}
	return nil
}

func (d taskStore) lease(owner, id string) (func(), error) {
	// Keep leases out of the watched directory. Kqueue allocates a
	// descriptor for each immediate child of a watched directory.
	if err := ensureSubdir(d.path("leases")); err != nil {
		return nil, err
	}
	// Serialize opening and removing lock files, never the requests. This
	// avoids racing a waiter on a retired inode. A crash releases both OS
	// locks and the next lookup can reuse the abandoned file.
	index := d.path("leases/index.lock")
	path := d.path("leases/" + fingerprint([]byte(owner+"\x00"+id)) + ".lock")
	unlock, err := fileLock(index, true)
	if err != nil {
		return nil, err
	}
	release, err := fileLock(path, false)
	unlock()
	if err != nil {
		return nil, err
	}
	return func() {
		end, err := fileLock(index, true)
		release()
		if err == nil {
			_ = os.Remove(path)
			end()
		}
	}, nil
}

func (d taskStore) reserve(owner, id, action, digest string) (*ticket, *Receipt, error) {
	if !requestKey.MatchString(id) {
		return nil, nil, errInvalid
	}
	release, err := d.lease(owner, id)
	if err == errBusy {
		return nil, nil, errRequestPending
	}
	if err != nil {
		return nil, nil, err
	}
	q, err := d.snapshot()
	if err != nil {
		release()
		return nil, nil, err
	}
	recorded := q.receipt(owner, id)
	if recorded != nil {
		if action != recorded.Action || recorded.Digest != digest {
			release()
			return nil, nil, errRequestConflict
		}
		if recorded.State != "completed" && !(action == "turn" && (recorded.State == "failed" || recorded.State == "stopped")) {
			release()
			return nil, nil, errRequestUncertain
		}
		return &ticket{d, *recorded, release}, &recorded.Receipt, nil
	}
	p := savedReceipt{Receipt: Receipt{RequestID: id, Action: action, State: "accepted"}, Owner: owner, Digest: digest, At: time.Now().UnixMilli()}
	return &ticket{d, p, release}, nil, nil
}

func (q *queue) recordReceipt(p savedReceipt) error {
	if q.receipt(p.Owner, p.RequestID) != nil {
		return errRequestKnown
	}
	count := 0
	for _, v := range q.Receipts {
		if v.Owner == p.Owner {
			count++
		}
	}
	if count >= ownerReceipts || len(q.Receipts) >= maxReceipts {
		// A running prompt has a ten-minute deadline. Do not evict a live
		// reservation even if many short operations finish behind it.
		i := slices.IndexFunc(q.Receipts, func(v savedReceipt) bool {
			return (count < ownerReceipts || v.Owner == p.Owner) && (v.State != "accepted" || time.Since(time.UnixMilli(v.At)) > time.Hour)
		})
		if i < 0 {
			return errLimit
		}
		q.Receipts = slices.Delete(q.Receipts, i, i+1)
	}
	q.Receipts = append(q.Receipts, p)
	return nil
}

func (t *ticket) admit() error {
	return t.store.edit(func(q *queue) (bool, error) { return true, q.recordReceipt(t.savedReceipt) })
}
func (t *ticket) finish(state string) error {
	return t.store.edit(func(q *queue) (bool, error) {
		p := q.receipt(t.Owner, t.RequestID)
		if p == nil || p.Digest != t.Digest || p.State != "accepted" {
			return false, errStore
		}
		p.State = state
		return true, nil
	})
}

func (h *Host) RequestStatus(rev int, id string) (Receipt, error) {
	if !requestKey.MatchString(id) {
		return Receipt{}, errInvalid
	}
	s, err := h.taskService(rev)
	if err != nil {
		return Receipt{}, err
	}
	q, err := s.store.snapshot()
	if err != nil {
		return Receipt{}, err
	}
	result := Receipt{RequestID: id, State: "missing"}
	if p := q.receipt(s.owner, id); p != nil {
		result = p.Receipt
		if i := q.index(s.owner, p.ResourceID); i >= 0 {
			result.TaskStatus = q.Items[i].Status
		}
		if result.State == "accepted" {
			if release, err := s.store.lease(s.owner, id); err == nil {
				defer release()
				// The previous owner may have finished between our snapshot
				// and acquiring the lease. Re-read before reporting a crash.
				latest, e := s.store.snapshot()
				if e != nil {
					return Receipt{}, e
				}
				result.State = "unknown"
				if p := latest.receipt(s.owner, id); p != nil && p.State != "accepted" {
					result = p.Receipt
				}
			} else if err != errBusy {
				return Receipt{}, err
			}
		}
	}
	if err = h.lockReadRevision(rev); err != nil {
		return Receipt{}, err
	}
	defer h.mu.RUnlock()
	if h.auth.owner() != s.owner || h.auth.offline() {
		return Receipt{}, errGone
	}
	return result, nil
}

func (r TaskRequest) Mutation() bool {
	switch r.Action {
	case "list", "routine-open", "template-open":
		return false
	}
	return true
}

func (s taskService) reserveRequest(r TaskRequest) (*ticket, *Receipt, error) {
	scope := ""
	if r.Action == "create" || r.Action == "routine-save" && r.ID == "" {
		scope = s.folder.reference().Key
	}
	r.Locale = ""
	return s.store.reserve(s.owner, r.RequestID, r.Action, requestDigest(struct {
		Project string
		Input   TaskRequest
	}{scope, r}))
}

func (t *ticket) commitTask(q *queue, view *TaskList) error {
	if t == nil {
		return nil
	}
	p := t.savedReceipt
	p.State = "completed"
	if view.Selected != "" {
		p.ResourceID = view.Selected
	}
	if p.ResourceID == "" {
		switch {
		case p.Action == "routine-save" && len(q.Routines) > 0:
			p.ResourceID = q.Routines[len(q.Routines)-1].ID
		case p.Action == "template-save" && len(q.Templates) > 0:
			p.ResourceID = q.Templates[len(q.Templates)-1].ID
		}
	}
	if i := q.index(p.Owner, p.ResourceID); i >= 0 {
		p.TaskStatus = q.Items[i].Status
	}
	view.Receipt = &p.Receipt
	return q.recordReceipt(p)
}

func (s taskService) replay(receipt Receipt) (TaskList, error) {
	q, err := s.store.snapshot()
	if err != nil {
		return TaskList{}, err
	}
	index := -1
	if !strings.HasPrefix(receipt.Action, "template-") && !strings.HasPrefix(receipt.Action, "routine-") || receipt.Action == "routine-run" {
		index = q.index(s.owner, receipt.ResourceID)
		if index >= 0 {
			receipt.TaskStatus = q.Items[index].Status
		} else {
			receipt.TaskStatus = ""
		}
	}
	v, err := s.view(&q, index)
	if err != nil {
		return TaskList{}, err
	}
	v.Receipt = &receipt
	v.Cursor, _, _ = q.Journal.after(s.owner, s.folder.reference().Key, "")
	v.Running, err = s.store.active()
	return v, err
}
