package host

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestTaskResultPrecedence(t *testing.T) {
	for _, tc := range []struct {
		status                string
		paused                bool
		ctxErr, runErr        error
		wantStatus, wantError string
	}{
		{"canceling", true, context.DeadlineExceeded, errProject, "canceled", ""},
		{"interrupting", false, nil, nil, "interrupted", ""},
		{"running", true, context.DeadlineExceeded, errLimit, "interrupted", ""},
		{"running", false, context.Canceled, errRuntime, "interrupted", ""},
		{"running", false, context.DeadlineExceeded, errRuntime, "failed", "TIMEOUT"},
		{"running", false, nil, errConfig, "failed", errConfig.Error()},
		{"running", false, nil, errProject, "failed", errProject.Error()},
		{"running", false, nil, errLimit, "failed", errLimit.Error()},
		{"running", false, nil, errRuntime, "failed", errRuntime.Error()},
		{"running", false, nil, errors.New("private detail"), "failed", errWorker.Error()},
		{"running", false, nil, nil, "done", ""},
	} {
		task := savedTask{Task: Task{Status: tc.status}}
		task.finish(tc.paused, taskResult{ctxErr: tc.ctxErr, runErr: tc.runErr})
		if task.Status != tc.wantStatus || task.Error != tc.wantError || task.Updated == 0 {
			t.Fatalf("unexpected outcome for %s, expected %s/%s", tc.status, tc.wantStatus, tc.wantError)
		}
	}
}

func TestTaskClaimOrder(t *testing.T) {
	open := activeWindows{"": true}
	q := queue{Paused: true, Items: []savedTask{
		{Task: Task{ID: "completed", Status: "done"}},
		{Task: Task{ID: "scheduled", Status: "queued", Created: 1, Start: 4000}},
		{Task: Task{ID: "first", Status: "queued", Created: 100, Start: 10}},
		{Task: Task{ID: "second", Status: "queued", Created: 2, Start: 100}},
	}}
	if next, wait := q.claim(100, open); next != nil || wait != 0 {
		t.Fatal("paused worker was not idle")
	}
	q.Paused = false
	if next, wait := q.claim(99, open); next != nil || wait != time.Millisecond {
		t.Fatal("task dispatched before creation or start")
	}
	for _, id := range []string{"first", "second"} {
		next, wait := q.claim(100, open)
		if next == nil || next.ID != id || next.Status != "running" || wait != 0 {
			t.Fatal("claim did not preserve insertion order at equal deadlines")
		}
	}
	if next, wait := q.claim(100, open); next != nil || wait != time.Second {
		t.Fatal("scheduled work must recheck the queue at least every second")
	}
	if next, wait := q.claim(4000, open); next == nil || next.ID != "scheduled" || wait != 0 {
		t.Fatal("scheduled task was not claimed at its deadline")
	}
	if next, wait := q.claim(4001, open); next != nil || wait != 0 {
		t.Fatal("claimed a task twice")
	}
}
