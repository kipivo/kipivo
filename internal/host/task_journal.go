package host

import (
	"encoding/json"
	"slices"
)

// Store identifiers, never task bodies or copies of model output. Events and
// the changes they describe are part of the same atomic queue replacement.
const journalSize = 256

type TaskEvent struct {
	Kind   string `json:"kind"`
	ID     string `json:"id,omitempty"`
	Status string `json:"status,omitempty"`
}
type journalEntry struct {
	Owner, Token string
	Event        TaskEvent
}
type taskJournal struct {
	Base    string         `json:",omitempty"`
	Entries []journalEntry `json:",omitempty"`
}
type resource struct{ owner, id, kind string }
type publicQueue map[resource]string

func (q *queue) projection() publicQueue {
	m := make(publicQueue, len(q.Items)+len(q.Routines)+len(q.Templates)+1)
	put := func(k resource, v any) { raw, _ := json.Marshal(v); m[k] = string(raw) }
	for _, v := range q.Items {
		put(resource{v.Owner, v.ID, "task"}, v.Task)
	}
	for _, v := range q.Routines {
		put(resource{v.Owner, v.ID, "routine"}, v.Routine)
	}
	for _, v := range q.Templates {
		put(resource{v.Owner, v.ID, "template"}, v.TaskTemplate)
	}
	put(resource{kind: "service"}, q.Paused)
	return m
}

func (q *queue) journalChanges(old publicQueue) {
	current := q.projection()
	var changes []resource
	for k, v := range current {
		if v != old[k] {
			changes = append(changes, k)
		}
	}
	for k := range old {
		if _, ok := current[k]; !ok {
			changes = append(changes, k)
		}
	}
	for _, k := range changes {
		event := TaskEvent{Kind: k.kind, ID: k.id}
		if _, ok := current[k]; !ok {
			event.Kind += "-removed"
		} else if k.kind == "task" {
			event.Status = q.Items[q.index(k.owner, k.id)].Status
		}
		q.Journal.Entries = append(q.Journal.Entries, journalEntry{k.owner, randomID(), event})
	}
	if n := len(q.Journal.Entries) - journalSize; n > 0 {
		q.Journal.Base = q.Journal.Entries[n-1].Token
		q.Journal.Entries = slices.Clone(q.Journal.Entries[n:])
	}
}

// Cursor tokens are opaque and scoped to both the viewer and the project.
// A lost cursor, account switch or evicted prefix requires a fresh snapshot.
func (j taskJournal) after(owner, project, cursor string) (string, []TaskEvent, bool) {
	scope := owner + "\x00" + project + "\x00"
	token := func(id string) string { return fingerprint([]byte(scope + id))[:32] }
	last := token(j.Base)
	seen := cursor == last
	var events []TaskEvent
	for _, v := range j.Entries {
		if v.Owner != "" && v.Owner != owner {
			continue
		}
		last = token(v.Token)
		if seen {
			events = append(events, v.Event)
		}
		if cursor == last {
			seen = true
		}
	}
	return last, events, !seen
}

// A delta includes only the newest version of each affected task. Order
// and workspace membership come from that exact queue snapshot.
type TaskDelta struct {
	From, Cursor            string
	Reset                   bool
	Events                  []TaskEvent
	Items                   []Task
	Order, WorkspaceIDs     []string
	Unread                  int
	Paused, Running, Shared bool
}

func (q *queue) delta(s taskService, cursor string) TaskDelta {
	current := s.folder.reference()
	last, events, reset := q.Journal.after(s.owner, current.Key, cursor)
	out := TaskDelta{From: cursor, Cursor: last, Reset: reset, Events: events, Paused: q.Paused, Order: []string{}, WorkspaceIDs: []string{}, Items: []Task{}}
	changed := map[string]bool{}
	for _, e := range events {
		if e.Kind == "task" {
			changed[e.ID] = true
		}
	}
	for i := len(q.Items) - 1; i >= 0; i-- {
		t := q.Items[i]
		if t.Owner != s.owner {
			continue
		}
		out.Order = append(out.Order, t.ID)
		if reset || changed[t.ID] {
			out.Items = append(out.Items, t.Task)
		}
		if t.Unread {
			out.Unread++
		}
		if current.Key != "" && current == t.projectRef {
			out.WorkspaceIDs = append(out.WorkspaceIDs, t.ID)
		}
	}
	return out
}
