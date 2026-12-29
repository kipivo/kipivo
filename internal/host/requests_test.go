package host

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestRequestAdmissionAcrossClients(t *testing.T) {
	first := reviewHost(t)
	store, _ := first.runtime.taskStore()
	unlock, err := store.lockService()
	if err != nil {
		t.Fatal(err)
	}
	defer unlock()
	first.space.sources.profiles = []Profile{{ID: "local", Name: "Example"}}
	second := localTestHost(first.runtime, first.dialogs)
	t.Cleanup(second.Close)
	second.space.folder = first.space.folder
	second.space.sources.profiles = first.space.sources.profiles
	second.space.startChat("local")
	entered, release := make(chan struct{}), make(chan struct{})
	var granted atomic.Int32
	first.dialogs.Confirm = func(context.Context, string, string, string, string) bool {
		granted.Add(1)
		close(entered)
		<-release
		return true
	}
	second.dialogs.Confirm = func(context.Context, string, string, string, string) bool { granted.Add(1); return true }
	request := TaskRequest{RequestID: "job_001_test", Action: "create", Title: "one", Goal: "a single run", Provider: "local", RunAfterQuit: true}
	done := make(chan error, 1)
	go func() { _, e := first.Tasks(t.Context(), first.space.version, request); done <- e }()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		close(release)
		t.Fatal("no confirmation")
	}
	_, err = second.Tasks(t.Context(), second.space.version, request)
	close(release)
	if err != errRequestPending {
		t.Fatal("admitted twice", err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	rev := second.space.version
	if _, err = second.Tasks(t.Context(), rev, TaskRequest{Action: "pause"}); err != nil {
		t.Fatal(err)
	}
	view, err := second.Tasks(t.Context(), rev, request)
	if err != nil || len(view.Items) != 1 || view.Selected == "" || !view.Paused || view.Receipt == nil || view.Receipt.ResourceID != view.Selected || granted.Load() != 1 {
		t.Fatal("replay changed queue or repeated approval", err)
	}
	request.Goal = "change"
	if _, err = second.Tasks(t.Context(), rev, request); err != errRequestConflict || granted.Load() != 1 {
		t.Fatal("collision", err)
	}
	status, err := second.RequestStatus(rev, request.RequestID)
	if err != nil || status.State != "completed" || status.ResourceID != view.Selected || status.TaskStatus != "queued" {
		t.Fatal("missing durable receipt", err)
	}
	second.auth.accountID = "different"
	status, err = second.RequestStatus(rev, request.RequestID)
	if err != nil || status.State != "missing" || status.ResourceID != "" {
		t.Fatal("other owner's receipt")
	}
}

func TestRequestAdmissionSurvivesLostTurn(t *testing.T) {
	var calls atomic.Int32
	h, _ := nativeFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"only once\"}}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	})
	r := TurnRequest{RequestID: randomID(), Revision: h.space.version, Question: "sample question that must never be persisted"}
	first, err := h.Send(t.Context(), r, nil)
	if err != nil || len(first.Messages) != 1 || first.Messages[0].Answer != "only once" {
		t.Fatal("initial turn", err)
	}
	r.Revision = first.Revision
	again, err := h.Send(t.Context(), r, nil)
	if err != nil || again.Revision != first.Revision || calls.Load() != 1 || len(again.Messages) != 1 {
		t.Fatal("billed twice", err)
	}
	r.Question = "changed input"
	if _, err = h.Send(t.Context(), r, nil); err != errRequestConflict {
		t.Fatal("missing conflict", err)
	}
	d, _ := h.runtime.taskStore()
	data, err := loadPrivate(d.path("queue.json"), maxQueueBytes)
	if err != nil || strings.Contains(string(data), "sample question") || strings.Contains(string(data), "only once") {
		t.Fatal("ledger persisted conversation text")
	}
	lost := randomID()
	tick, _, err := d.reserve("guest", lost, "turn", "scope")
	if err != nil {
		t.Fatal(err)
	}
	if err = tick.admit(); err != nil {
		t.Fatal(err)
	}
	if receipt, err := h.RequestStatus(r.Revision, lost); err != nil || receipt.State != "accepted" {
		t.Fatal("missing admission", err)
	}
	tick.release()
	if receipt, err := h.RequestStatus(r.Revision, lost); err != nil || receipt.State != "unknown" {
		t.Fatal("abandoned request considered successful", err)
	}
	if _, _, err = d.reserve("guest", lost, "turn", "scope"); err != errRequestUncertain {
		t.Fatal("repeated uncertain turn")
	}
}

func TestRequestAdmissionOutcomes(t *testing.T) {
	for _, state := range []string{"failed", "stopped"} {
		t.Run(state, func(t *testing.T) {
			var calls atomic.Int32
			h, _ := nativeFixture(t, func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if state == "failed" {
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n")
				w.(http.Flusher).Flush()
				select {
				case <-r.Context().Done():
				case <-time.After(5 * time.Second):
					t.Error("transport did not stop")
				}
			})
			input := TurnRequest{Revision: h.space.version, Question: "not a successful run", RequestID: randomID()}
			out, err := h.Send(t.Context(), input, func(e TurnEvent) error {
				if e.Event.Type == "delta" {
					h.Stop(e.RunID)
				}
				return nil
			})
			if err != nil || len(out.Messages) != 1 || out.Messages[0].Error == "" {
				t.Fatal("missing failure", err)
			}
			v, err := h.RequestStatus(out.Revision, input.RequestID)
			if err != nil || v.State != state {
				t.Fatal(v.State, err)
			}
			input.Revision = out.Revision
			if recovered, err := h.Send(t.Context(), input, nil); err != nil || len(recovered.Messages) != 1 || calls.Load() != 1 {
				t.Fatal("failed request replayed", err)
			}
		})
	}
}

func TestRequestAdmissionRetention(t *testing.T) {
	q := queue{}
	long := savedReceipt{Owner: "one", Receipt: Receipt{RequestID: randomID(), State: "accepted"}, At: time.Now().UnixMilli()}
	if err := q.recordReceipt(long); err != nil {
		t.Fatal(err)
	}
	for i := range ownerReceipts + 1 {
		if err := q.recordReceipt(savedReceipt{Owner: "one", Receipt: Receipt{RequestID: fmt.Sprintf("older-%04d", i), State: "completed"}}); err != nil {
			t.Fatal(err)
		}
	}
	if len(q.Receipts) != ownerReceipts || q.receipt("one", long.RequestID) == nil || q.receipt("one", "older-0000") != nil {
		t.Fatal("invalid retention policy")
	}
	if err := q.recordReceipt(savedReceipt{Owner: "two", Receipt: long.Receipt}); err != nil {
		t.Fatal("receipt visible across users", err)
	}
}

func TestRequestJournalResumesAndResets(t *testing.T) {
	h := reviewHost(t)
	rev := h.space.version
	s, _ := h.taskService(rev)
	before, err := h.FollowTasks(t.Context(), rev, "")
	if err != nil || !before.Reset || before.Cursor == "" {
		t.Fatal("missing initial snapshot", err)
	}
	first, second := randomID(), randomID()
	insert := func(owner, id string) error {
		return s.store.edit(func(q *queue) (bool, error) {
			q.Items = append(q.Items, savedTask{Task: Task{ID: id, Title: "sample", Status: taskQueued}, Goal: "private", Owner: owner, projectRef: s.folder.reference()})
			return true, nil
		})
	}
	if err = insert("guest", first); err != nil {
		t.Fatal(err)
	}
	if err = insert("other", randomID()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	added, err := h.FollowTasks(ctx, rev, before.Cursor)
	if err != nil || added.Reset || len(added.Events) != 1 || len(added.Items) != 1 || len(added.WorkspaceIDs) != 1 || added.Items[0].ID != first {
		t.Fatal("bad delta", err)
	}
	done := make(chan error, 1)
	go func() { time.Sleep(100 * time.Millisecond); done <- insert("guest", second) }()
	update, err := h.FollowTasks(ctx, rev, added.Cursor)
	if e := <-done; e != nil {
		t.Fatal(e)
	}
	if err != nil || len(update.Items) != 1 || update.Items[0].ID != second || len(update.Order) != 2 {
		t.Fatal("watch missed commit", err)
	}
	q, _ := s.store.snapshot()
	encoded, _ := json.Marshal(q.Journal)
	if strings.Contains(string(encoded), "sample") || strings.Contains(string(encoded), "private") {
		t.Fatal("journal retained answer or title")
	}
	for i := range journalSize + 1 {
		old := q.projection()
		q.Items[0].Updated = int64(i) + 1
		q.journalChanges(old)
	}
	if delta := q.delta(s, added.Cursor); !delta.Reset || len(delta.Items) != 2 || len(q.Journal.Entries) != journalSize {
		t.Fatal("lost prefix did not force a snapshot")
	}
	s.owner = "other"
	if next := q.delta(s, update.Cursor); !next.Reset || len(next.Items) != 1 || next.Items[0].ID == first {
		t.Fatal("cursor crossed scope")
	}
}
