package host

import (
	"context"
	"encoding/json"
)

type DataSummary struct {
	ProfileDir     string `json:"profileDir"`
	HistoryEnabled bool   `json:"historyEnabled"`
	HistoryBytes   int64  `json:"historyBytes"`
	TasksTotal     int    `json:"tasksTotal"`
	TasksCompleted int    `json:"tasksCompleted"`
	ProvidersCount int    `json:"providersCount"`
	SettingsExport string `json:"settingsExport"`
}

func (h *Host) DataSummary(ctx context.Context, rev int) (DataSummary, error) {
	if err := h.lockRevision(rev); err != nil {
		return DataSummary{}, err
	}
	defer h.mu.Unlock()
	if ctx.Err() != nil {
		return DataSummary{}, errGone
	}
	summary := DataSummary{
		ProfileDir:     h.runtime.Profile,
		HistoryEnabled: h.space.history.enabled,
		ProvidersCount: len(h.space.sources.profiles),
	}
	if !h.auth.offline() {
		summary.HistoryBytes = h.historyFileSize()
		summary.TasksTotal, summary.TasksCompleted = h.ownerTaskCounts()
	}
	exported := h.space.settings
	exported.UpdatedAt = 0
	if raw, err := json.MarshalIndent(exported, "", "  "); err == nil {
		summary.SettingsExport = string(raw)
	}
	return summary, nil
}

func (h *Host) historyFileSize() int64 {
	store, err := h.historyStore()
	if err != nil {
		return 0
	}
	return store.bytes()
}

func (h *Host) ownerTaskCounts() (total, completed int) {
	store, err := h.runtime.taskStore()
	if err != nil {
		return 0, 0
	}
	q, err := store.snapshot()
	if err != nil {
		return 0, 0
	}
	owner := h.auth.owner()
	for _, item := range q.Items {
		if item.Owner != owner {
			continue
		}
		total++
		if item.deletable() {
			completed++
		}
	}
	return total, completed
}

func (h *Host) ClearCompletedTasks(ctx context.Context, rev int, locale string) (State, error) {
	return h.change(rev, func() error {
		if h.auth.offline() {
			return errAccount
		}
		store, err := h.runtime.taskStore()
		if err != nil {
			return err
		}
		if !h.dialogs.Confirm(ctx, "clear-tasks", locale, string(store), "") {
			return nil
		}
		if ctx.Err() != nil {
			return errGone
		}
		owner := h.auth.owner()
		var removed []string
		err = store.edit(func(q *queue) (bool, error) {
			removed = q.clearCompleted(owner)
			return len(removed) > 0, nil
		})
		if err != nil {
			return err
		}
		for _, id := range removed {
			_ = store.deleteAnswer(id)
		}
		return nil
	})
}

func (h *Host) OpenAccountPortal(rev int, tab string) error {
	if err := h.lockRevision(rev); err != nil {
		return err
	}
	site := string(h.auth.site)
	browse := h.dialogs.Browse
	h.mu.Unlock()
	if site == "" || browse == nil {
		return errAccount
	}
	switch tab {
	case "", "profile", "preferences", "security", "linked", "sessions":
	default:
		return errInvalid
	}
	target := site + "/console"
	if tab != "" {
		target += "?account=" + tab
	}
	if browse(target) != nil {
		return errAccount
	}
	return nil
}
