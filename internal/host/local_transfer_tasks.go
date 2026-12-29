package host

// A paused routine and all its runs move as a unit. Deleted routines may
// still have completed runs, grouped by the original immutable routine ID.
type localTaskSelection struct {
	items, routines, templates []int
}

func (s localTaskSelection) empty() bool {
	return len(s.items)+len(s.routines)+len(s.templates) == 0
}

func (t savedTask) transferable() bool {
	switch t.Status {
	case taskDone, taskCanceled, taskInterrupted, taskFailed:
		return !t.attached()
	}
	return false
}

func (q *queue) localTaskSelection(from string) localTaskSelection {
	blocked := make(map[string]bool)
	for _, r := range q.Routines {
		if r.Owner != from || !r.Paused {
			blocked[r.ID] = true
		}
	}
	for _, t := range q.Items {
		if t.RoutineID != "" && (t.Owner != from || !t.transferable()) {
			blocked[t.RoutineID] = true
		}
	}
	var selected localTaskSelection
	for i, t := range q.Items {
		if t.Owner == from && t.transferable() && !blocked[t.RoutineID] {
			selected.items = append(selected.items, i)
		}
	}
	for i, r := range q.Routines {
		if r.Owner == from && !blocked[r.ID] {
			selected.routines = append(selected.routines, i)
		}
	}
	for i, v := range q.Templates {
		if v.Owner == from {
			selected.templates = append(selected.templates, i)
		}
	}
	return selected
}

// The queue never grows during transfer. Check the destination's independent
// retention budgets without evicting other records or deleting answers.
func (q *queue) checkLocalTransfer(to string) error {
	seen := make(map[string]bool)
	byRoutine := make(map[string]int)
	tasks, runs, routines, templates := 0, 0, 0, 0
	for _, item := range q.Items {
		if seen[item.ID] {
			return errStore
		}
		seen[item.ID] = true
		if item.Owner != to {
			continue
		}
		if item.RoutineID == "" {
			tasks++
		} else {
			runs++
			byRoutine[item.RoutineID]++
			if byRoutine[item.RoutineID] > maxRunsPerRoutine {
				return errLimit
			}
		}
	}
	for _, r := range q.Routines {
		if seen[r.ID] {
			return errStore
		}
		seen[r.ID] = true
		if r.Owner == to {
			routines++
		}
	}
	for _, v := range q.Templates {
		if seen[v.ID] {
			return errStore
		}
		seen[v.ID] = true
		if v.Owner == to {
			templates++
		}
	}
	if tasks > maxOwnerTasks || runs > maxOwnerRuns || routines > maxRoutines || templates > maxTemplates {
		return errLimit
	}
	return nil
}

func (h *Host) moveLocalTasks(from, to string) error {
	if !validLocalTransfer(from, to) {
		return errAccount
	}
	store, err := h.runtime.taskStore()
	if err != nil {
		return err
	}
	// Index changes, removal notifications and new-owner notifications
	// commit together under queue.lock. Moving records never wakes a worker.
	return store.edit(func(q *queue) (bool, error) {
		selected := q.localTaskSelection(from)
		if selected.empty() {
			return false, errGone
		}
		moved := make(map[string]bool)
		for _, i := range selected.items {
			t := &q.Items[i]
			t.Owner, t.RunAfterQuit = to, false
			moved[t.ID] = true
		}
		for _, i := range selected.routines {
			r := &q.Routines[i]
			r.Owner, r.RunAfterQuit, r.Version = to, false, randomID()
			moved[r.ID] = true
		}
		for _, i := range selected.templates {
			v := &q.Templates[i]
			v.Owner, v.Version = to, randomID()
			moved[v.ID] = true
		}
		// Keep admission receipts with the original caller to prevent a
		// delayed retry of a chargeable request. Retire its old result link.
		for i := range q.Receipts {
			p := &q.Receipts[i]
			if p.Owner == from && moved[p.ResourceID] {
				p.ResourceID, p.TaskStatus = "", ""
			}
		}
		return true, q.checkLocalTransfer(to)
	})
}
