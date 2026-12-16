//go:build darwin || linux

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/egoist/mygo"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/localrpc"
	"kipivo.local/kipivo/internal/provider"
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
		if gui.host.store != nil {
			t.Fatal("GUI became writer")
		}
		return gui
	}
	gui := connect()
	for _, method := range []string{"Account.Session", "Desktop.Info", "Chat.SaveDraft", "Schedules.TakeFocus", "invalid"} {
		if _, err := localrpc.Call(ctx, h.root, owner, method); err == nil {
			t.Errorf("accepted %s", method)
		}
	}
	if _, err := localrpc.Call(ctx, h.root, "wrong", "Bots.ListBots"); err == nil {
		t.Fatal("cross profile access")
	}
	result, err := gui.requireSession(ctx, mygo.CallInfo{Method: "Bots.ListBots"}, func(context.Context) (any, error) { t.Fatal("local workspace call"); return nil, nil })
	var bots []BotView
	if err != nil || json.Unmarshal(result.(json.RawMessage), &bots) != nil || len(bots) != 1 {
		t.Fatal("remote call", err)
	}
	if !bots[0].WebSearch || !bots[0].FetchContent || bots[0].ScheduledWebSearch || bots[0].ScheduledFetchContent {
		t.Fatal("daemon web permissions")
	}
	raw, err := localrpc.Call(ctx, h.root, owner, "Bots.CreateBot", CreateBotInput{Name: "Peer", Specialty: "review"})
	var peer BotView
	if err != nil || json.Unmarshal(raw, &peer) != nil || peer.Specialty != "review" {
		t.Fatal("remote bot", err)
	}
	if _, err := localrpc.Call(ctx, h.root, "wrong", "Bots.SetPartnership", bots[0].ID, peer.ID, true); err == nil {
		t.Fatal("cross-profile partnership")
	}
	if _, err := localrpc.Call(ctx, h.root, "wrong", "Bots.GetDelegation", "run", "call"); err == nil {
		t.Fatal("cross-profile approval detail")
	}
	var team []BotView
	if raw, err := localrpc.Call(ctx, h.root, owner, "Bots.SetPartnership", bots[0].ID, peer.ID, true); err != nil || json.Unmarshal(raw, &team) != nil || len(team) != 2 || len(team[0].PartnerIDs) != 1 || len(team[1].PartnerIDs) != 1 {
		t.Fatal("remote partnership", err)
	}
	var target storage.Conversation
	if raw, err := localrpc.Call(ctx, h.root, owner, "Chat.CreateConversation", chat.CreateInput{Title: "Read only", BotID: peer.ID}); err != nil || json.Unmarshal(raw, &target) != nil || target.ID == "" {
		t.Fatal("remote conversation", err)
	}
	if _, err := localrpc.Call(ctx, h.root, "wrong", "Chat.PreviewConversation", target.ID); err == nil {
		t.Fatal("cross-profile preview")
	}
	var preview ConversationPreview
	if raw, err := localrpc.Call(ctx, h.root, owner, "Chat.PreviewConversation", target.ID); err != nil || json.Unmarshal(raw, &preview) != nil || preview.BotName != peer.Name || preview.Title != target.Title || preview.ID != target.ID {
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
	gui.shutdown()
	if s, err := localrpc.Inspect(ctx, h.root); err != nil || s.Owner != owner {
		t.Fatal("GUI quit stopped the daemon")
	}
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

func testRemoteTask(t *testing.T, ctx context.Context, h *workspaceHost, owner string, c storage.Conversation) {
	t.Helper()
	m := h.chat.runs.(*agent.Manager)
	source, a := failedPlan(t, &h.chat, m, c)
	rpc := func(out any, method string, args ...any) {
		t.Helper()
		if _, err := localrpc.Call(ctx, h.root, "wrong", "Chat."+method, args...); err == nil {
			t.Fatal("cross-account " + method)
		}
		raw, err := localrpc.Call(ctx, h.root, owner, "Chat."+method, args...)
		if err != nil || json.Unmarshal(raw, out) != nil {
			t.Fatal("task rpc", method, err)
		}
	}
	var center agent.WorkspaceTaskPage
	rpc(&center, "ListWorkspaceTasks", storage.WorkspaceTaskQuery{State: "review"})
	if len(center.Items) != 1 || center.Items[0].Task.ReportID != "" || center.Items[0].Task.Uncertain != 1 {
		t.Fatal("missing interrupted remote task")
	}
	var page agent.TaskPage
	rpc(&page, "ListTasks", c.ID, "", 20)
	if len(page.Items) != 1 || page.Items[0].TaskID != source.TaskID {
		t.Fatal("missing remote task")
	}
	if _, err := localrpc.Call(ctx, h.root, owner, "Chat.ListTasks", c.ID, "", 51); err == nil {
		t.Fatal("oversized remote page")
	}
	var p agent.TaskResumePreview
	rpc(&p, "PreviewTaskResume", source)
	req := agent.ResumeTaskInput{Source: source, PreviewHash: p.PreviewHash, ClientRequestID: "remote-retry", AcknowledgedCallIDs: p.UnknownCalls}
	var first, second agent.TaskAccepted
	rpc(&first, "ResumeTask", req)
	rpc(&second, "ResumeTask", req)
	m.Wait()
	if first != second || a.CallCount() != 1 {
		t.Fatal("remote duplicate")
	}
	var d agent.TaskDetail
	rpc(&d, "GetTask", c.ID, source.TaskID, first.RunID)
	if len(d.Steps) != 1 || d.ReportID == "" {
		t.Fatal("missing remote result")
	}
	var view agent.TaskRunView
	rpc(&view, "InspectTask", c.ID, source.TaskID, first.RunID)
	var trace agent.TaskTracePage
	rpc(&trace, "TaskTrace", c.ID, source.TaskID, first.RunID, 0, view.LastSeq)
	if trace.Gap || int64(len(trace.Events)) != view.LastSeq || view.Usage.Calls != 1 {
		t.Fatal("incomplete trace")
	}
	var compared agent.TaskComparison
	rpc(&compared, "CompareTaskAttempts", c.ID, source.TaskID, 0, 0)
	if compared.Before.RunID != source.SourceRunID || compared.After.RunID != first.RunID || compared.Before.Steps[0].Checkpoint.State != "uncertain" {
		t.Fatal("invalid remote comparison")
	}
	if _, err := localrpc.Call(ctx, h.root, owner, "Chat.CancelWorkspaceTask", c.ID, source.TaskID, source.SourceRunID); err == nil {
		t.Fatal("accepted stale cancellation")
	}
	rpc(&center, "ListWorkspaceTasks", storage.WorkspaceTaskQuery{State: "finished"})
	if len(center.Items) != 1 || center.Items[0].Task.RunID != first.RunID || center.Items[0].Task.Uncertain != 0 {
		t.Fatal("bad classification after retry")
	}
	var body agent.ArtifactPage
	rpc(&body, "ReadTaskArtifact", c.ID, source.TaskID, d.Steps[0].Checkpoint.ArtifactID, 0, 0)
	if body.Text != "字🙂text" {
		t.Fatal("invalid remote body")
	}
	// Edit through the same narrow bindings, replay twice with one ID,
	// then restore the old revision without admitting more work.
	current := center.Items[0]
	var plan storage.TaskPlan
	rpc(&plan, "PlanVersion", c.ID, d.PlanAnchor, d.PlanRevision)
	plan.Steps[0].Text = "revised step"
	rpc(&plan, "SaveTaskPlan", c.ID, current.SelectionRevision, plan)
	latest := agent.TaskResumeSource{ConversationID: c.ID, TaskID: source.TaskID, SourceRunID: first.RunID, ExpectedRevision: current.SelectionRevision}
	rpc(&p, "PreviewTaskReplay", latest)
	replayReq := agent.ResumeTaskInput{Source: latest, PreviewHash: p.PreviewHash, ClientRequestID: "remote-replay"}
	var replay, again agent.TaskAccepted
	rpc(&replay, "ReplayTask", replayReq)
	rpc(&again, "ReplayTask", replayReq)
	m.Wait()
	if replay != again || replay.AttemptNo != 3 || a.CallCount() != 2 {
		t.Fatal("duplicate remote replay")
	}
	rpc(&center, "ListWorkspaceTasks", storage.WorkspaceTaskQuery{})
	latest.SourceRunID = replay.RunID
	latest.ExpectedRevision = center.Items[0].SelectionRevision
	restore := agent.TaskRestoreSource{Latest: latest, HistoricalRunID: first.RunID}
	var preview agent.TaskRestorePreview
	rpc(&preview, "PreviewTaskRestore", restore)
	rpc(&plan, "RestoreTaskPlan", restore, preview.PreviewHash)
	if plan.Steps[0].Text != "step" || a.CallCount() != 2 {
		t.Fatal("restore dispatched")
	}
	if _, err := localrpc.Call(ctx, h.root, owner, "Chat.RestoreTaskPlan", restore, preview.PreviewHash); err == nil {
		t.Fatal("stale restore")
	}

}
