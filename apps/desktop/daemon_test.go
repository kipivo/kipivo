//go:build darwin || linux

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/egoist/mygo"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/localrpc"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/skills"
	"kipivo.local/kipivo/internal/storage"
)

func TestDaemonAccountAndGUIReconnect(t *testing.T) {
	a := windowTestAccount(t, func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, `{"user":{"id":"fixture"}}`) })
	h := a.host
	h.headless = true
	owner := preferenceOwner(a.baseURL, "fixture")
	// A readiness deadline must not tear down the daemon during a cold Pi
	// launch or while checking the profile lock after a GUI reconnect.
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	ready := make(chan struct{})
	done := make(chan error, 1)
	go func() { done <- localrpc.Serve(ctx, h.root, a.daemonHandler(stop), func() { close(ready) }) }()
	select {
	case <-ready:
	case err := <-done:
		t.Fatal(err)
	case <-time.After(10 * time.Second):
		t.Fatal("daemon startup timed out")
	}
	if _, err := localrpc.Call(ctx, h.root, "wrong", "activate"); err == nil {
		t.Fatal("activated unverified owner")
	}
	if _, err := localrpc.Call(ctx, h.root, owner, "Automations.ListPlugins", "fixture"); err == nil {
		t.Fatal("locked plugin library accessible")
	}
	if _, err := localrpc.Call(ctx, h.root, owner, "Bots.ListBots"); err == nil {
		t.Fatal("locked workspace accessible")
	}
	connect := func() *Account {
		gui := testHost(t)
		gui.host.root = h.root
		gui.host.remote = true
		if err := gui.activate(gui.windowContext(), owner); err != nil {
			t.Fatal(err)
		}
		if gui.host.runtime != nil {
			t.Fatal("GUI became writer")
		}
		return gui
	}
	gui := connect()
	for _, method := range []string{"Account.Session", "Account.Startup", "Desktop.Info", "Chat.SaveDraft", "Schedules.TakeFocus", "Permissions.GetDefaultBotWebPermissions", "Automations.Unread", "Schedules.ListSchedules", "Schedules.Overview", "Schedules.RunNow", "invalid"} {
		if _, err := localrpc.Call(ctx, h.root, owner, method); err == nil {
			t.Errorf("accepted %s", method)
		}
	}
	if _, err := localrpc.Call(ctx, h.root, "wrong", "Bots.ListBots"); err == nil {
		t.Fatal("cross profile access")
	}
	result, err := gui.requireSession(ctx, mygo.CallInfo{Method: "Bots.ListBots"}, func(context.Context) (any, error) { t.Fatal("local workspace call"); return nil, nil })
	var bots []storage.BotView
	if err != nil || json.Unmarshal(result.(json.RawMessage), &bots) != nil || len(bots) != 1 {
		t.Fatal("remote call", err)
	}
	if !bots[0].WebSearch || !bots[0].FetchContent || bots[0].ScheduledWebSearch || bots[0].ScheduledFetchContent {
		t.Fatal("daemon web permissions")
	}
	raw, err := localrpc.Call(ctx, h.root, owner, "Bots.SaveBot", SaveBotInput{Name: "Peer", Specialty: "review"})
	var peer storage.BotView
	if err != nil || json.Unmarshal(raw, &peer) != nil || peer.Specialty != "review" {
		t.Fatal("remote bot", err)
	}
	if _, err := localrpc.Call(ctx, h.root, "wrong", "Bots.SetPartnership", bots[0].ID, peer.ID, true); err == nil {
		t.Fatal("cross-profile partnership")
	}
	if _, err := localrpc.Call(ctx, h.root, "wrong", "Bots.GetDelegation", "run", "call"); err == nil {
		t.Fatal("cross-profile approval detail")
	}
	var team []storage.BotView
	if raw, err := localrpc.Call(ctx, h.root, owner, "Bots.SetPartnership", bots[0].ID, peer.ID, true); err != nil || json.Unmarshal(raw, &team) != nil || len(team) != 2 || len(team[0].PartnerIDs) != 1 || len(team[1].PartnerIDs) != 1 {
		t.Fatal("remote partnership", err)
	}
	var created ChatCommandResult
	if raw, err := localrpc.Call(ctx, h.root, owner, "Chat.Invoke", ChatCommand{Create: &chat.CreateInput{Title: "Read only", BotID: peer.ID}}); err != nil || json.Unmarshal(raw, &created) != nil || created.Create == nil || created.Create.Conversation.ID == "" || created.Create.Composer == nil {
		t.Fatal("remote conversation", err)
	}
	target := created.Create.Conversation
	ref := ConversationRef{ConversationID: target.ID}
	if _, err := localrpc.Call(ctx, h.root, owner, "Chat.Invoke", ChatCommand{Draft: &DraftSave{ConversationRef: ref, Content: new("unsent")}}); err != nil {
		t.Fatal(err)
	}
	file, err := localrpc.Call(ctx, h.root, owner, "Chat.Invoke", ChatCommand{Add: &AddTextAttachmentInput{
		ConversationID: target.ID, Name: "attached.txt", Content: "private-fixture-content",
	}})
	var attached ChatCommandResult
	if err != nil || json.Unmarshal(file, &attached) != nil || attached.Add == nil || attached.Add.ID == "" ||
		bytes.Contains(file, []byte("private-fixture-content")) || bytes.Contains(file, []byte("storagePath")) {
		t.Fatalf("unexpected attachment metadata: %v", err)
	}
	for _, withComposer := range []bool{true, false} {
		var snap ChatQueryResult
		raw, err := localrpc.Call(ctx, h.root, owner, "Chat.Query", ChatQuery{Get: &ConversationLookup{ConversationRef: ref, WithComposer: withComposer}})
		if err != nil || json.Unmarshal(raw, &snap) != nil || snap.Get == nil || snap.Get.Conversation.ID != target.ID ||
			(snap.Get.Composer != nil) != withComposer || (withComposer && snap.Get.Composer.Draft != "unsent") {
			t.Fatalf("wrong remote composer mode %t: %v", withComposer, err)
		}
		if bytes.Contains(raw, []byte("private-fixture-content")) || bytes.Contains(raw, []byte("storagePath")) ||
			bytes.Contains(raw, []byte(attached.Add.ID)) != withComposer || bytes.Contains(raw, []byte("unsent")) != withComposer {
			t.Fatalf("unexpected data in conversation snapshot with composer=%t", withComposer)
		}
	}
	if _, err := localrpc.Call(ctx, h.root, owner, "Chat.Invoke", ChatCommand{Remove: &AttachmentRemoval{ConversationRef: ref, AttachmentID: attached.Add.ID}}); err != nil {
		t.Fatal(err)
	}
	if _, err := localrpc.Call(ctx, h.root, owner, "Chat.Invoke", ChatCommand{Draft: &DraftSave{ConversationRef: ref, Content: new("")}}); err != nil {
		t.Fatal(err)
	}
	var overview ScheduleQueryResult
	if raw, err := localrpc.Call(ctx, h.root, owner, "Schedules.Query", ScheduleQuery{Overview: &ScheduleList{}}); err != nil || json.Unmarshal(raw, &overview) != nil || overview.Overview == nil || overview.Overview.Items == nil {
		t.Fatal("schedule overview", err)
	}
	var inbox struct {
		Items  []json.RawMessage `json:"items"`
		Unread int               `json:"unread"`
	}
	if raw, err := localrpc.Call(ctx, h.root, owner, "Automations.InboxPage", "", "", 0); err != nil || json.Unmarshal(raw, &inbox) != nil || inbox.Items == nil || inbox.Unread != 0 {
		t.Fatal("inbox page", err)
	}
	if _, err := localrpc.Call(ctx, h.root, "wrong", "Schedules.Query", ScheduleQuery{Overview: &ScheduleList{}}); err == nil {
		t.Fatal("cross-profile overview")
	}
	if _, err := localrpc.Call(ctx, h.root, "wrong", "Chat.Query", ChatQuery{Preview: &ref}); err == nil {
		t.Fatal("cross-profile preview")
	}
	var preview ChatQueryResult
	if raw, err := localrpc.Call(ctx, h.root, owner, "Chat.Query", ChatQuery{Preview: &ref}); err != nil || json.Unmarshal(raw, &preview) != nil || preview.Preview == nil || preview.Preview.BotName != peer.Name || preview.Preview.Title != target.Title || preview.Preview.ID != target.ID {
		t.Fatal("remote preview", err)
	}
	testRemoteTask(t, ctx, h, owner, target)
	searchInput := SaveSearchSettingsInput{Primary: "searxng", SearxURL: "https://search.example.org", Fallback: "none"}
	if _, err := localrpc.Call(ctx, h.root, "wrong", "Providers.SaveSearchSettings", searchInput); err == nil {
		t.Fatal("cross-profile search settings")
	}
	if _, err := localrpc.Call(ctx, h.root, owner, "Providers.SaveSearchSettings", searchInput); err != nil {
		t.Fatal(err)
	}
	if _, err := localrpc.Call(ctx, h.root, "wrong", "Automations.ListPlugins", bots[0].ID); err == nil {
		t.Fatal("cross-profile plugin access")
	}
	if catalog, err := localrpc.Call(ctx, h.root, owner, "Automations.ListPlugins", bots[0].ID); err != nil || string(catalog) != "[]" {
		t.Fatal("remote plugin catalog", err)
	}
	testRemoteCatalog(t, gui, bots[0].ID)
	gui.shutdown()
	if s, err := localrpc.Inspect(ctx, h.root); err != nil || s.Owner != owner {
		t.Fatal("GUI quit stopped the daemon")
	}
	testRemoteSchedules(t, ctx, h, owner, bots[0].ID)
	if _, err := localrpc.Call(ctx, h.root, owner, "run", localrpc.Run{RequestID: "01361d50-8f6b-4084-b879-741034b06b2a", Bot: bots[0].ID, Prompt: "hello", Model: provider.FixtureModelID, Provider: provider.FixtureProviderID}); err != nil {
		t.Fatal(err)
	}
	second := connect()
	var settings SearchSettingsView
	if data, err := localrpc.Call(ctx, h.root, owner, "Providers.GetSearchSettings"); err != nil || json.Unmarshal(data, &settings) != nil || settings.Primary != "searxng" {
		t.Fatal("daemon lost search settings", err)
	}
	second.deactivate()
	if s, err := localrpc.Inspect(ctx, h.root); err != nil {
		t.Fatal("inspect after sign-out", err)
	} else if s.Owner != "" {
		t.Fatal("sign-out didn't release the profile")
	}
	if _, err := localrpc.Call(t.Context(), h.root, "", "stop"); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("daemon shutdown timed out")
	}
}

func testRemoteCatalog(t *testing.T, gui *Account, bot string) {
	t.Helper()
	h := gui.host
	ctx := t.Context()
	pkg := skills.Package{Files: []skills.File{{Path: "prompts/remote-test.md", Content: "Review $@"}}}
	preview, _, err := skills.Parse(pkg)
	if err != nil {
		t.Fatal(err)
	}
	cmd := CatalogCommand{InstallSkill: &SkillInstall{Package: pkg, Reviewed: preview.Version}}
	const method = "Automations.Invoke"
	if _, err := localrpc.Call(ctx, h.root, "other", method, bot, cmd); err == nil {
		t.Fatal("cross-profile catalog command")
	}
	if _, err := localrpc.Call(ctx, h.root, h.owner, "Automations.InstallSkill", pkg, ""); err == nil {
		t.Fatal("legacy installation bypassed review")
	}
	for _, in := range []any{"Chat.StartRun", map[string]any{"Account.Session": true}, CatalogCommand{
		InstallSkill: cmd.InstallSkill, BindSkill: &SkillBinding{Mode: skillManual},
	}} {
		if _, err := localrpc.Call(ctx, h.root, h.owner, method, bot, in); err == nil {
			t.Fatal("accepted unknown or ambiguous catalog command")
		}
	}
	// Exercise the same typed payload that the WebView interceptor forwards.
	raw, err := gui.requireSession(ctx, mygo.CallInfo{Method: method, Args: []any{bot, cmd}}, func(context.Context) (any, error) {
		t.Fatal("catalog command ran on the client")
		return nil, nil
	})
	var result CatalogUpdate
	if err != nil || json.Unmarshal(raw.(json.RawMessage), &result) != nil || result.Plugins != nil || result.Servers != nil {
		t.Fatal("remote command did not return the affected catalog", err)
	}
	for _, item := range result.Skills {
		if item.Name == preview.Name && item.Version == preview.Version && !item.Enabled {
			return
		}
	}
	t.Fatal("remote installation did not return the reviewed, disabled skill")
}

func testRemoteTask(t *testing.T, ctx context.Context, h *workspaceHost, owner string, c storage.Conversation) {
	t.Helper()
	m := h.tasks.runs
	source, a := failedPlan(t, &h.chat, &h.tasks, c)
	rpc := func(out any, method string, args ...any) {
		t.Helper()
		if _, err := localrpc.Call(ctx, h.root, "wrong", "Tasks."+method, args...); err == nil {
			t.Fatal("cross-account " + method)
		}
		raw, err := localrpc.Call(ctx, h.root, owner, "Tasks."+method, args...)
		if err != nil || json.Unmarshal(raw, out) != nil {
			t.Fatal("task rpc", method, err)
		}
	}
	query := func(in TaskQuery) TaskQueryResult {
		t.Helper()
		var out TaskQueryResult
		rpc(&out, "Query", in)
		return out
	}
	center := query(TaskQuery{Workspace: &storage.WorkspaceTaskQuery{State: "review"}}).Workspace
	if len(center.Items) != 1 || center.Items[0].Task.ReportID != "" || center.Items[0].Task.Uncertain != 1 {
		t.Fatal("missing interrupted remote task")
	}
	page := query(TaskQuery{History: &agent.TaskHistoryQuery{ConversationID: c.ID, Limit: 20}}).History.Page
	if len(page.Items) != 1 || page.Items[0].TaskID != source.TaskID {
		t.Fatal("missing remote task")
	}
	if _, err := localrpc.Call(ctx, h.root, owner, "Tasks.Query", TaskQuery{History: &agent.TaskHistoryQuery{ConversationID: c.ID, Limit: 51}}); err == nil {
		t.Fatal("oversized remote page")
	}
	var p agent.TaskResumePreview
	rpc(&p, "PreviewAttempt", "resume", source)
	req := agent.ResumeTaskInput{Source: source, PreviewHash: p.PreviewHash, ClientRequestID: "remote-retry", AcknowledgedCallIDs: p.UnknownCalls}
	var first, second agent.TaskAccepted
	for _, mode := range []string{"", "unknown", "replay"} {
		if _, err := localrpc.Call(ctx, h.root, owner, "Tasks.SubmitAttempt", mode, req); err == nil {
			t.Fatal("wrong attempt mode accepted over RPC")
		}
	}
	rpc(&first, "SubmitAttempt", "resume", req)
	rpc(&second, "SubmitAttempt", "resume", req)
	m.Wait()
	if first != second || a.CallCount() != 1 {
		t.Fatal("remote duplicate")
	}
	d := query(TaskQuery{History: &agent.TaskHistoryQuery{ConversationID: c.ID, TaskID: source.TaskID, RunID: first.RunID}}).History.Detail
	if len(d.Steps) != 1 || d.ReportID == "" {
		t.Fatal("missing remote result")
	}
	ref := AttemptRef{ConversationID: c.ID, TaskID: source.TaskID, RunID: first.RunID}
	inspection := query(TaskQuery{Inspect: &ref}).Inspect
	view := inspection.View
	trace := query(TaskQuery{Trace: &TraceQuery{AttemptRef: ref, Through: view.LastSeq}}).Trace
	if inspection.Trace.Through != view.LastSeq || len(inspection.Trace.Events) != len(trace.Events) {
		t.Fatal("inspection lost the pinned first page")
	}
	if trace.Gap || int64(len(trace.Events)) != view.LastSeq || view.Usage.Calls != 1 {
		t.Fatal("incomplete trace")
	}
	compared := query(TaskQuery{Compare: &ComparisonQuery{ConversationID: c.ID, TaskID: source.TaskID}}).Compare
	if compared.Before.RunID != source.SourceRunID || compared.After.RunID != first.RunID || compared.Before.Steps[0].Checkpoint.State != "uncertain" {
		t.Fatal("invalid remote comparison")
	}
	if _, err := localrpc.Call(ctx, h.root, owner, "Tasks.Invoke", TaskCommand{Cancel: &AttemptRef{ConversationID: c.ID, TaskID: source.TaskID, RunID: source.SourceRunID}}); err == nil {
		t.Fatal("accepted stale cancellation")
	}
	center = query(TaskQuery{Workspace: &storage.WorkspaceTaskQuery{State: "finished"}}).Workspace
	if len(center.Items) != 1 || center.Items[0].Task.RunID != first.RunID || center.Items[0].ReportMessageID == "" || center.Items[0].ReportMessageID != d.ReportMessageID || center.Items[0].Task.Uncertain != 0 {
		t.Fatal("bad classification after retry")
	}
	body := query(TaskQuery{Artifact: &ArtifactQuery{ConversationID: c.ID, TaskID: source.TaskID, ArtifactID: d.Steps[0].Checkpoint.ArtifactID}}).Artifact
	if body.Text != "字🙂text" {
		t.Fatal("invalid remote body")
	}
	// Edit through the same narrow bindings, replay twice with one ID,
	// then restore the old revision without admitting more work.
	current := center.Items[0]
	plans := query(TaskQuery{Plans: &PlanLookup{ConversationID: c.ID, Versions: []PlanReference{
		{Anchor: d.PlanAnchor, Revision: d.PlanRevision}, {Anchor: d.PlanAnchor, Revision: d.PlanRevision + 1},
	}}}).Plans
	if len(plans) != 2 || plans[0] == nil || plans[1] != nil {
		t.Fatal("missing plan version was substituted")
	}
	plan := *plans[0]
	plan.Steps[0].Text = "revised step"
	var saved TaskCommandResult
	rpc(&saved, "Invoke", TaskCommand{Save: &PlanSave{PlanSelection: PlanSelection{ConversationID: c.ID, Revision: current.SelectionRevision}, Plan: &plan}})
	if saved.Save == nil || saved.Save.Revision <= plan.Revision {
		t.Fatal("revision not advanced")
	}
	latest := agent.TaskResumeSource{ConversationID: c.ID, TaskID: source.TaskID, SourceRunID: first.RunID, ExpectedRevision: current.SelectionRevision}
	rpc(&p, "PreviewAttempt", "replay", latest)
	replayReq := agent.ResumeTaskInput{Source: latest, PreviewHash: p.PreviewHash, ClientRequestID: "remote-replay"}
	var replay, again agent.TaskAccepted
	rpc(&replay, "SubmitAttempt", "replay", replayReq)
	rpc(&again, "SubmitAttempt", "replay", replayReq)
	m.Wait()
	if replay != again || replay.AttemptNo != 3 || a.CallCount() != 2 {
		t.Fatal("duplicate remote replay")
	}
	center = query(TaskQuery{Workspace: &storage.WorkspaceTaskQuery{}}).Workspace
	latest.SourceRunID = replay.RunID
	latest.ExpectedRevision = center.Items[0].SelectionRevision
	restore := agent.TaskRestoreSource{Latest: latest, HistoricalRunID: first.RunID}
	var preview agent.TaskRestorePreview
	rpc(&preview, "PreviewRestore", restore)
	rpc(&plan, "RestorePlan", restore, preview.PreviewHash)
	if plan.Steps[0].Text != "step" || a.CallCount() != 2 {
		t.Fatal("restore dispatched")
	}
	if _, err := localrpc.Call(ctx, h.root, owner, "Tasks.RestorePlan", restore, preview.PreviewHash); err == nil {
		t.Fatal("stale restore")
	}

}

func TestDaemonScheduleResultAlwaysWakesWatchers(t *testing.T) {
	a := testHost(t)
	h := a.host
	h.headless = true
	owner := preferenceOwner("https://fixture.invalid", "test")
	if err := a.activateBackground(t.Context(), owner); err != nil {
		t.Fatal(err)
	}
	start, err := h.events.next(t.Context(), owner, wakeCursor{})
	if err != nil {
		t.Fatal(err)
	}
	for _, enabled := range []bool{false, true} {
		h.schedules.notifications.Store(enabled)
		h.schedules.service.OnResult("occ")
		ctx, cancel := context.WithTimeout(t.Context(), 300*time.Millisecond)
		next, err := h.events.next(ctx, owner, start.Cursor)
		cancel()
		if err != nil || next.Owner != owner || next.ScheduleChanged != "occ" || (next.Occurrence != "") != enabled {
			t.Fatalf("schedule result with notifications=%v: %v", enabled, err)
		}
		start = next
	}
}

func TestDaemonCancelsInFlightProviderReads(t *testing.T) {
	a := testHost(t)
	h := a.host
	h.headless = true
	owner := preferenceOwner("https://fixture.invalid", "cancel")
	if err := a.activateBackground(t.Context(), owner); err != nil {
		t.Fatal(err)
	}
	started := make(chan struct{}, 1)
	aborted := make(chan struct{}, 1)
	release := make(chan struct{})
	providerServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		started <- struct{}{}
		select {
		case <-r.Context().Done():
			aborted <- struct{}{}
		case <-release:
		}
	}))
	defer providerServer.Close()
	rec, err := h.providers.SaveProvider(SaveProviderInput{DisplayName: "cancel", Endpoint: providerServer.URL, APIKey: "fixture"})
	if err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(t.Context())
	ready := make(chan struct{})
	done := make(chan error, 1)
	go func() { done <- localrpc.Serve(ctx, h.root, a.daemonHandler(stop), func() { close(ready) }) }()
	select {
	case <-ready:
	case err := <-done:
		stop()
		t.Fatal("daemon startup", err)
	case <-time.After(5 * time.Second):
		stop()
		t.Fatal("daemon startup timed out")
	}
	defer func() {
		close(release)
		stop()
		if err := <-done; err != nil {
			t.Error(err)
		}
	}()
	for _, tc := range []struct {
		method string
		args   []any
	}{
		{"Providers.ListModels", []any{rec.ID}},
		{"Providers.InspectModel", []any{rec.ID, "model"}},
		{"Providers.EnableModelTools", []any{rec.ID, "model"}},
	} {
		call, cancel := context.WithCancel(ctx)
		result := make(chan error, 1)
		go func() { _, err := localrpc.Call(call, h.root, owner, tc.method, tc.args...); result <- err }()
		select {
		case <-started:
		case err := <-result:
			cancel()
			t.Fatalf("%s stopped before reaching provider: %v", tc.method, err)
		case <-time.After(3 * time.Second):
			cancel()
			t.Fatal("provider was not reached")
		}
		cancel()
		select {
		case <-aborted:
		case <-time.After(time.Second):
			t.Fatalf("%s outlived its caller", tc.method)
		}
		if err := <-result; err == nil {
			t.Fatalf("%s accepted a cancelled response", tc.method)
		}
	}
}
