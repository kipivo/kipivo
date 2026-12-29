package host

import "time"

type pendingChatDelivery struct {
	task   savedTask
	answer string
}

// deliverCompletedChatTasks appends finished ChatID-bound scheduled task
// results back into their originating conversation and marks them delivered.
// Returns true when the workspace state was updated and published.
func (h *Host) deliverCompletedChatTasks(rev int, s taskService, q *queue) bool {
	var ready []pendingChatDelivery
	for _, item := range q.Items {
		if item.Owner != s.owner || item.ChatID <= 0 || item.Delivered {
			continue
		}
		if item.Status != taskDone && item.Status != taskFailed && item.Status != taskReview {
			continue
		}
		var answer string
		if item.hasAnswer() {
			answer, _ = s.store.answer(item.ID)
		}
		ready = append(ready, pendingChatDelivery{task: item, answer: answer})
	}
	if len(ready) == 0 {
		return false
	}

	h.mu.Lock()
	if h.turns.busy() || h.space.version != rev || h.auth.offline() || h.auth.owner() != s.owner {
		h.mu.Unlock()
		return false
	}
	delivered := make(map[string]bool, len(ready))
	markRead := make(map[string]bool, len(ready))
	changed := false
	for _, item := range ready {
		var target *conversation
		for _, c := range h.space.chats {
			if c.ID == item.task.ChatID {
				target = c
				break
			}
		}
		delivered[item.task.ID] = true
		if target == nil {
			continue
		}
		when := item.task.Finished
		if when <= 0 {
			when = item.task.Updated
		}
		if when <= 0 {
			when = time.Now().UnixMilli()
		}
		ex := Exchange{
			Question: item.task.Title,
			Answer:   item.answer,
			Error:    item.task.Error,
			Steps:    []Event{},
		}
		target.messages = append(target.messages, ex)
		target.size += ex.memory()
		target.Updated = when
		changed = true
		if h.space.current == target {
			markRead[item.task.ID] = true
		}
		body := item.task.Title
		if item.task.Error != "" {
			body += " (failed)"
		}
		notifyDesktop("Kipivo", body)
	}
	if changed {
		h.remember()
		h.publish()
	}
	h.mu.Unlock()

	_ = s.store.edit(func(live *queue) (bool, error) {
		mutated := false
		for i := range live.Items {
			item := &live.Items[i]
			if item.Owner != s.owner || !delivered[item.ID] || item.Delivered {
				continue
			}
			item.Delivered = true
			if markRead[item.ID] {
				item.Unread = false
			}
			mutated = true
		}
		return mutated, nil
	})
	return changed
}
