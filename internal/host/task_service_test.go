package host

import (
	"context"
	"path/filepath"
	"testing"
	"time"
)

func TestRecoverTasksWithoutReplay(t *testing.T) {
	r := Runtime{Profile: filepath.Join(t.TempDir(), ".kipivo", "test")}
	d, err := r.taskStore()
	if err != nil {
		t.Fatal(err)
	}
	err = d.edit(func(q *queue) (bool, error) {
		for _, status := range []string{"running", "interrupting", "canceling", "done", "failed", "interrupted"} {
			q.Items = append(q.Items, savedTask{Task: Task{ID: randomID(), Status: status}, Owner: "guest"})
		}
		return true, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if err = r.RunService(t.Context()); err != nil {
		t.Fatal(err)
	}
	err = d.edit(func(q *queue) (bool, error) {
		expected := []string{"interrupted", "interrupted", "canceled", "done", "failed", "interrupted"}
		for i, status := range expected {
			if q.Items[i].Status != status {
				t.Fatalf("unexpected recovery for item %d", i)
			}
		}
		return false, nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestPauseAndImmediateRestart(t *testing.T) {
	h := reviewHost(t)
	d, err := h.runtime.taskStore()
	if err != nil {
		t.Fatal(err)
	}
	release, err := fileLock(d.path("service.lock"), false)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	id := randomID()
	if err = d.edit(func(q *queue) (bool, error) {
		q.Items = []savedTask{
			{Task: Task{ID: id, Status: "running"}, Owner: "guest"},
			{Task: Task{ID: randomID(), Status: "queued", Start: time.Now().Add(time.Hour).UnixMilli()}, Owner: "guest"},
		}
		return true, nil
	}); err != nil {
		t.Fatal(err)
	}
	for _, action := range []string{"pause", "start"} {
		result, err := h.Tasks(t.Context(), h.space.version, TaskRequest{Action: action})
		if err != nil || len(result.Items) != 2 || result.Items[0].Status != "queued" || result.Items[1].Status != "interrupting" {
			t.Fatal("restart cleared interruption or lost queued task")
		}
	}
}
func TestScheduledProjectReplacement(t *testing.T) {
	h := reviewHost(t)
	task := savedTask{projectRef: projectRef{Key: "different", Root: h.space.folder.path}}
	if _, err := h.runtime.executeTask(context.Background(), task); err != errProject {
		t.Fatal("replacement directory accepted")
	}
}
