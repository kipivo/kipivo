package sqlite

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/storage"
)

func TestV15PlanCallsRecoveryAndCascade(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	old, err := openWithOptions(ctx, dir, openOptions{migrations: defaultMigrations[:14]})
	if err != nil {
		t.Fatal(err)
	}
	const id = "conversation"
	if err = old.Conversations().Create(ctx, storage.Conversation{ID: id}); err != nil {
		t.Fatal(err)
	}
	if err = old.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	r := db.Conversations()
	if err = r.SavePlan(ctx, id, storage.TaskPlan{Revision: 1, Goal: "goal", Steps: []storage.PlanStep{{Text: "one", Done: true}}}); err != nil {
		t.Fatal(err)
	}
	call := storage.ModelCall{ConversationID: id, ID: "A", Kind: "intent"}
	if err = r.StartCall(ctx, call); err != nil {
		t.Fatal(err)
	}
	call.ID = "B"
	if err = r.StartCall(ctx, call); err != nil {
		t.Fatal(err)
	}
	call.Status = "failed"
	call.ProviderRequestID = "req-b"
	if err = r.EndCall(ctx, call); err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	r = db.Conversations()
	plans, err := r.Plans(ctx, id)
	if err != nil || len(plans) != 1 || !plans[0].Steps[0].Done {
		t.Fatal("lost plan", err)
	}
	got, err := r.Calls(ctx, id, 100)
	if err != nil || len(got) != 2 || got[0].ProviderRequestID != "req-b" || got[0].Status != "failed" || got[1].Status != "interrupted" {
		t.Fatal("lost failure or interruption", err)
	}
	if err = r.Delete(ctx, id); err != nil {
		t.Fatal(err)
	}
	if got, err := r.Calls(ctx, id, 100); err != nil || len(got) != 0 {
		t.Fatal("orphan model calls", err)
	}
	if plans, err := r.Plans(ctx, id); err != nil || len(plans) != 0 {
		t.Fatal("orphan plan", err)
	}
}

func TestV16RetainsKnownPlanWithoutInventingOlderRevisions(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	old, err := openWithOptions(ctx, dir, openOptions{migrations: defaultMigrations[:15]})
	if err != nil {
		t.Fatal(err)
	}
	// The current conversation reader also filters private executions (v22).
	// Seed the v15 fixture without using a later schema's read projection.
	bot, err := old.Bots().EnsureDefault(ctx)
	if err != nil {
		t.Fatal(err)
	}
	c := storage.Conversation{ID: "c", BotID: bot.ID}
	if err = old.Conversations().Create(ctx, c); err != nil {
		t.Fatal(err)
	}
	if _, err = old.db.ExecContext(ctx, `INSERT INTO task_plans VALUES ('c','',7,'existing',?)`, []byte(`[{"text":"first","done":true}]`)); err != nil {
		t.Fatal(err)
	}
	if _, err = old.db.ExecContext(ctx, `INSERT INTO bot_memories VALUES ('note',?, 'existing',?,?)`, c.BotID, formatTime(time.Now()), formatTime(time.Now())); err != nil {
		t.Fatal(err)
	}
	if err = old.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	repo := db.Conversations()
	previous, err := repo.PlanVersion(ctx, c.ID, "", 7)
	if err != nil || len(previous.Steps) != 1 || !previous.Steps[0].Done || previous.ParentRevision != 0 {
		t.Fatal("lost v15 plan", err)
	}
	if _, err = repo.PlanVersion(ctx, c.ID, "", 6); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("unknown revision should be missing")
	}
	if err = repo.SavePlan(ctx, c.ID, previous); err == nil {
		t.Fatal("overwrote original revision")
	}
	if err = repo.SavePlan(ctx, c.ID, storage.TaskPlan{Revision: 8, ParentRevision: 7, Steps: []storage.PlanStep{}}); err != nil {
		t.Fatal(err)
	}
	plans, err := repo.Plans(ctx, c.ID)
	if err != nil || len(plans) != 1 || plans[0].Revision != 8 || plans[0].Goal != "" {
		t.Fatal("wrong head after clear", err)
	}
	notes, err := db.Memories().ListByBot(ctx, c.BotID)
	if err != nil || len(notes) != 1 || notes[0].ID != "note" || notes[0].ReplacesID != "" {
		t.Fatal("lost v15 memory", err)
	}
	if err = repo.Delete(ctx, c.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = repo.PlanVersion(ctx, c.ID, "", 7); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("orphaned history")
	}
}

func TestCallPagesBoundPayloadAndScopeDetails(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	repo := db.Conversations()
	for _, id := range []string{"a", "b"} {
		if err = repo.Create(ctx, storage.Conversation{ID: id}); err != nil {
			t.Fatal(err)
		}
	}
	ids := make([]string, 4000)
	for i := range ids {
		ids[i] = fmt.Sprintf("msg_%08x-5a21-415f-815b-%012x", i*10241, i*37891)
	}
	call := storage.ModelCall{Kind: "chat", ModelID: "offline", ConversationID: "a", Snapshot: storage.ContextSnapshot{MessageIDs: ids}}
	data, _ := json.Marshal(call)
	if len(data)*100 <= 16<<20 {
		t.Fatal("fixture must exceed old RPC limit")
	}
	for i := range 100 {
		call.ID = fmt.Sprintf("call-%03d", i)
		if err = repo.StartCall(ctx, call); err != nil {
			t.Fatal(err)
		}
	}
	var before string
	seen := 0
	for range 4 {
		page, err := repo.CallPage(ctx, "a", before)
		if err != nil || len(page.Items) != 25 {
			t.Fatal("bad header page", err)
		}
		raw, err := json.Marshal(page)
		if err != nil || len(raw) > 32<<10 || strings.Contains(string(raw), "snapshot") {
			t.Fatal("header includes snapshot")
		}
		for _, item := range page.Items {
			if item.ID != fmt.Sprintf("call-%03d", 99-seen) || item.ModelID != "offline" || item.Status != "running" {
				t.Fatal("inconsistent cursor")
			}
			seen++
		}
		if before == "" {
			call.ID = "new"
			if err = repo.StartCall(ctx, call); err != nil {
				t.Fatal(err)
			}
		}
		before = page.Next
	}
	if before != "" || seen != 100 {
		t.Fatal("extra or missing page")
	}
	detail, err := repo.Call(ctx, "a", "call-025")
	if err != nil || len(detail.Snapshot.MessageIDs) != 4000 {
		t.Fatal("missing snapshot", err)
	}
	if _, err = repo.Call(ctx, "b", "call-025"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("cross-conversation detail")
	}
	if p, err := repo.CallPage(ctx, "b", "call-025"); err != nil || len(p.Items) != 0 {
		t.Fatal("cross-conversation cursor")
	}
}
