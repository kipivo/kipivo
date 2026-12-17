package scheduler_test

import (
	"strings"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/scheduler"
	"kipivo.local/kipivo/internal/skills"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

func TestImmediatePiSkillAndInbox(t *testing.T) {
	ctx := t.Context()
	root := t.TempDir()
	db, err := sqlite.Open(ctx, root)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	bot, err := db.Bots().EnsureDefault(ctx)
	if err != nil {
		t.Fatal(err)
	}
	info, err := db.Skills().Install(ctx, skills.Package{Files: []skills.File{{Path: "SKILL.md", Content: "---\nname: demo\ndescription: Demo\n---\nmarker-123"}}}, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Skills().Bind(ctx, bot.ID, info.Name, info.Version, true, false); err != nil {
		t.Fatal(err)
	}
	next := time.Now().UTC().Truncate(time.Minute).Add(time.Hour)
	err = db.Schedules().Create(ctx, storage.Schedule{ID: "demo", BotID: bot.ID, Name: "test", CronExpr: "0 10 * * *", Timezone: "UTC", Prompt: "/skill:demo plan", ProviderID: provider.FixtureProviderID, ModelID: provider.FixtureModelID, MissedPolicy: storage.MissedRunOnce, Enabled: true, NextRunAt: next})
	if err != nil {
		t.Fatal(err)
	}
	adapter := provider.NewFixtureAdapter("")
	mgr := agent.NewManager(db, adapter)
	svc := scheduler.NewService(db, chat.NewService(db), mgr)
	if err := svc.RunNow(ctx, "demo"); err != nil {
		t.Fatal(err)
	}
	svc.Wait()
	mgr.Wait()
	req := adapter.LastRequest()
	if req == nil || !strings.Contains(req.Instructions, "marker-123") {
		t.Fatal("skill missing from model request")
	}
	sched, err := db.Schedules().Get(ctx, "demo")
	if err != nil || !sched.NextRunAt.Equal(next) {
		t.Fatal("manual run changed cron")
	}
	page, err := db.InboxPage(ctx, "", "unread", 0)
	rows := page.Items
	if err != nil || len(rows) != 1 || page.Unread != 1 || page.HasMore {
		t.Fatal("unread result", err, len(rows))
	}
	item := rows[0]
	if item.Status != storage.OccurrenceCompleted || item.MessageID == "" || item.ConversationID == "" {
		t.Fatal("missing answer")
	}
	events, err := db.Runs().ListEventsAfter(ctx, item.RunID, 0)
	if err != nil || len(events) == 0 || strings.Contains(string(events[0].Payload), "marker-123") || !strings.Contains(string(events[0].Payload), info.Version) {
		t.Fatal("skill metadata missing or sensitive text logged")
	}
	if err := db.MarkRead(ctx, item.ID); err != nil {
		t.Fatal(err)
	}
	if n, err := db.Unread(ctx); err != nil || n != 0 {
		t.Fatal("mark read", err)
	}
	if err := db.SaveNotifications(ctx, true); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := sqlite.Open(ctx, root)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if on, err := reopened.Notifications(ctx); err != nil || !on {
		t.Fatal("preference lost")
	}
}
