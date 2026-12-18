package agent

import (
	"testing"

	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

func TestRunCapabilities(t *testing.T) {
	db, m, conv := openTaskTest(t)
	a := &toolOnceAdapter{FixtureAdapter: provider.NewFixtureAdapter("test")}
	m.RegisterAdapter(a)
	bot := storage.BotView{ID: conv.BotID, WebSearch: true, ScheduledFetchContent: true, PartnerIDs: []string{"peer"}}
	check := func(providerID, zone string, proposals ProposalCapabilities, access ToolCapabilities) {
		t.Helper()
		got, err := m.ResolveRunCapabilities(t.Context(), bot, providerID, provider.FixtureModelID, zone)
		if err != nil || got.Model.ProviderID != providerID || got.Capabilities.Proposals != proposals || got.Capabilities.Tools != access {
			t.Fatalf("unexpected capabilities: %+v, %v", got.Capabilities, err)
		}
	}
	off := ToolCapabilities{WebSearch: ToolUnavailable, WebFetch: ToolUnavailable, Delegation: ToolUnavailable}
	both := ProposalCapabilities{Memory: true, Schedule: true, NextSteps: true}
	// An incomplete executor cannot expose web tools, even with stored grants.
	check(a.ID(), "UTC", both, off)
	eval := permissions.NewEvaluator(db.GrantStore())
	m.SetToolRuntime(tools.NewDefaultRegistry(nil), eval, nil)
	check(a.ID(), "UTC", both, off)
	m.SetToolRuntime(tools.NewDefaultRegistry(nil), eval, tools.NewFixtureWebExecutor())
	check("work", "UTC", ProposalCapabilities{}, off) // text-only model
	access := ToolCapabilities{WebSearch: ToolGranted, WebFetch: ToolRequiresApproval, Delegation: ToolRequiresApproval}
	check(a.ID(), "", ProposalCapabilities{Memory: true, NextSteps: true}, access)
	bot.PartnerIDs = nil
	access.Delegation = ToolUnavailable
	check(a.ID(), "UTC", both, access)
	if a.calls != 0 {
		t.Fatal("capability read called the model")
	}
}

func TestComposerScopeRequiresPlainSend(t *testing.T) {
	in := StartRunInput{Composer: true, Intent: IntentSend, Trigger: storage.TriggerInteractive, Content: preference}
	if !in.plainSend() {
		t.Fatal("a timezone is not required for memory review")
	}
	for _, change := range []func(*StartRunInput){
		func(q *StartRunInput) { q.Intent = IntentEditSend },
		func(q *StartRunInput) { q.Intent = IntentRegenerate },
		func(q *StartRunInput) { q.Content = "@peer hello" },
		func(q *StartRunInput) { q.Content = "/translate hello" },
		func(q *StartRunInput) { q.Content = "conv_123" },
		func(q *StartRunInput) { q.Work = &WorkOptions{} },
		func(q *StartRunInput) { q.Trigger = storage.TriggerScheduled },
		func(q *StartRunInput) { q.detachedBot = "detached" },
		func(q *StartRunInput) { q.scheduled = &scheduledJob{} },
	} {
		q := in
		change(&q)
		if q.plainSend() {
			t.Fatal("accepted an ineligible composer request")
		}
	}
}
