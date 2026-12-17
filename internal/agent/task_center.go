package agent

import (
	"context"
	"encoding/base64"
	"strings"
	"time"

	"kipivo.local/kipivo/internal/storage"
)

type WorkspaceTaskPage struct {
	Items []storage.WorkspaceTask `json:"items"`
	Next  string                  `json:"next"`
}

func (m *Manager) ListWorkspaceTasks(ctx context.Context, f storage.WorkspaceTaskQuery) (WorkspaceTaskPage, error) {
	var page WorkspaceTaskPage
	if len(f.BotID) > 256 || len(f.ConversationID) > 256 || len(f.Before) > 512 || f.Limit < 0 || f.Limit > 50 {
		return page, taskChanged()
	}
	if f.Limit == 0 {
		f.Limit = 20
	}
	switch f.State {
	case "", "active", "review", "finished":
	default:
		return page, taskChanged()
	}
	for _, s := range []*string{&f.From, &f.Until} {
		if *s != "" {
			if len(*s) > 64 {
				return page, taskChanged()
			}
			t, err := time.Parse(time.RFC3339Nano, *s)
			if err != nil {
				return page, taskChanged()
			}
			*s = t.UTC().Format(time.RFC3339Nano)
		}
	}
	if f.From != "" && f.Until != "" && strings.TrimSuffix(f.From, "Z") >= strings.TrimSuffix(f.Until, "Z") {
		return page, taskChanged()
	}
	var stamp, id string
	if f.Before != "" {
		raw, err := base64.RawURLEncoding.DecodeString(f.Before)
		if err != nil {
			return page, taskChanged()
		}
		stamp, id, _ = strings.Cut(string(raw), "\x00")
		t, err := time.Parse(time.RFC3339Nano, stamp)
		if err != nil || t.UTC().Format(time.RFC3339Nano) != stamp || !validText(id, 256) {
			return page, taskChanged()
		}
	}
	rows, err := m.store.Tasks().Workspace(ctx, f, stamp, id)
	if err != nil {
		return page, taskError(err)
	}
	if len(rows) > f.Limit {
		last := rows[f.Limit-1]
		page.Next = base64.RawURLEncoding.EncodeToString([]byte(last.CreatedAt + "\x00" + last.Task.TaskID))
		rows = rows[:f.Limit]
	}
	page.Items = rows
	return page, nil
}

func validAttemptIDs(conversation, task, run string) bool {
	return validText(conversation, 256) && validText(task, 256) && validText(run, 256)
}

// Never substitute a newer attempt for the one the user saw. CancelRun
// arbitrates simultaneous completion against the exact same run ID.
func (m *Manager) CancelWorkspaceTask(ctx context.Context, conversation, task, run string) error {
	if !validAttemptIDs(conversation, task, run) {
		return taskChanged()
	}
	err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		a, err := tx.Tasks().Attempt(ctx, conversation, task, "")
		if err != nil {
			return err
		}
		if a.RunID != run {
			return taskChanged()
		}
		r, err := tx.Runs().Get(ctx, run)
		if err != nil {
			return err
		}
		if r.Status.IsTerminal() || r.ConversationID != conversation || r.InputMessageID != a.InputMessageID || r.Trigger != storage.TriggerInteractive {
			return taskChanged()
		}
		return nil
	})
	if err != nil {
		return taskError(err)
	}
	status, err := m.CancelRun(ctx, run)
	if err == nil && status != storage.RunStatusCancelled {
		return taskChanged()
	}
	return taskError(err)
}

type TaskTracePage struct {
	Events  []storage.TaskTraceEvent `json:"events"`
	Through int64                    `json:"through"`
	LastSeq int64                    `json:"lastSeq"`
	Gap     bool                     `json:"gap"`
}

// Pin the upper bound for pagination. A new lastSeq tells a live reader
// when it should refresh without splicing two histories together.
func (m *Manager) TaskTrace(ctx context.Context, conversation, task, run string, after, through int64) (TaskTracePage, error) {
	var page TaskTracePage
	if !validAttemptIDs(conversation, task, run) || after < 0 || through < 0 {
		return page, taskChanged()
	}
	err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		a, err := tx.Tasks().Attempt(ctx, conversation, task, run)
		if err != nil {
			return err
		}
		r, err := tx.Runs().Get(ctx, run)
		if err != nil {
			return err
		}
		return readTrace(ctx, tx, a, r, after, through, &page)
	})
	if err != nil {
		return TaskTracePage{}, taskError(err)
	}
	return page, nil
}

func readTrace(ctx context.Context, tx storage.Tx, a storage.TaskAttempt, r storage.Run, after, through int64, page *TaskTracePage) error {
	if through == 0 {
		through = r.LastSeq
	}
	if r.ConversationID != a.ConversationID || r.InputMessageID != a.InputMessageID || r.Trigger != storage.TriggerInteractive || through > r.LastSeq || after > through {
		return taskChanged()
	}
	page.Through, page.LastSeq = through, r.LastSeq
	events, err := tx.Tasks().Trace(ctx, r.ID, after, through)
	if err != nil {
		return err
	}
	page.Events = events
	seq := after
	for _, event := range page.Events {
		if event.Seq != seq+1 {
			page.Gap = true
		}
		seq = event.Seq
	}
	if len(page.Events) < 64 && seq < through {
		page.Gap = true
	}
	return nil
}
