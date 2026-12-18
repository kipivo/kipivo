package agent

import (
	"testing"

	"kipivo.local/kipivo/internal/provider"
)

func nextStepsCall(raw string) provider.ToolProposal {
	return provider.ToolProposal{CallID: "next", ToolName: nextStepsTool, ArgumentsJSON: []byte(raw)}
}

func scheduleCall(raw string) provider.ToolProposal {
	return provider.ToolProposal{CallID: "schedule", ToolName: proposalTool, ArgumentsJSON: []byte(raw)}
}

func TestProposedNextStepsValidation(t *testing.T) {
	for _, tc := range []struct {
		name string
		raw  string
		want int
	}{
		{"one", `{"steps":["继续完善测试"]}`, 1},
		{"trimmed", `{"steps":["  继续完善测试  "]}`, 1},
		{"three", `{"steps":["一","二","三"]}`, 3},
		{"empty", `{"steps":[]}`, 0},
		{"too many", `{"steps":["一","二","三","四"]}`, 0},
		{"duplicate", `{"steps":["继续"," 继续 "]}`, 0},
		{"unknown key", `{"steps":["继续"],"run":true}`, 0},
		{"too long", `{"steps":["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]}`, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := len(proposedNextSteps([]byte(tc.raw))); got != tc.want {
				t.Fatalf("got %d steps, want %d", got, tc.want)
			}
		})
	}
}

func TestProposalSlotsCoexistAndDismissIndependently(t *testing.T) {
	note := memoryCall(noteArgs)
	next := nextStepsCall(`{"steps":["确认这条记忆","继续完善测试"]}`)
	m, snap, _, dispatches := runMemoryChat(t, preference, true, memoryTurn{
		text:  "完整正文",
		calls: []provider.ToolProposal{note, next},
		stop:  "tool_calls",
	})
	if dispatches != 0 {
		t.Fatalf("proposal tools dispatched %d times", dispatches)
	}
	ctx := t.Context()
	conversation := snap.Conversation
	state, err := m.TaskState(ctx, conversation.ID, conversation.SelectionRevision)
	if err != nil {
		t.Fatal(err)
	}
	if len(state.Candidates) != 1 || state.NextSteps == nil {
		t.Fatalf("expected both proposal slots, got memory=%d next=%#v", len(state.Candidates), state.NextSteps)
	}
	if state.Candidates[0].ProposalID == "" || state.NextSteps.ProposalID == "" || state.Candidates[0].ProposalID == state.NextSteps.ProposalID {
		t.Fatal("proposal slots did not receive independent handles")
	}
	if err := m.DismissNextSteps(conversation.ID, conversation.SelectionRevision+1, state.NextSteps.ProposalID); err == nil {
		t.Fatal("accepted a stale next steps revision")
	}

	if err := m.DismissNextSteps(conversation.ID, conversation.SelectionRevision, state.NextSteps.ProposalID); err != nil {
		t.Fatal(err)
	}
	afterDismiss, err := m.TaskState(ctx, conversation.ID, conversation.SelectionRevision)
	if err != nil {
		t.Fatal(err)
	}
	if len(afterDismiss.Candidates) != 1 || afterDismiss.NextSteps != nil {
		t.Fatalf("dismissing next steps changed memory slot: memory=%d next=%#v", len(afterDismiss.Candidates), afterDismiss.NextSteps)
	}

	if err := m.ReviewMemory(ctx, conversation.ID, conversation.SelectionRevision, afterDismiss.Candidates[0], true); err != nil {
		t.Fatal(err)
	}
	finalState, err := m.TaskState(ctx, conversation.ID, conversation.SelectionRevision)
	if err != nil {
		t.Fatal(err)
	}
	if len(finalState.Candidates) != 0 || finalState.NextSteps != nil {
		t.Fatalf("expected all slots cleared after review, got memory=%d next=%#v", len(finalState.Candidates), finalState.NextSteps)
	}
}

func TestScheduleMemoryAndNextStepsSlotsCoexist(t *testing.T) {
	const scheduleArgs = `{"kind":"once","when":"10分后","afterSeconds":600,"action":"reminder","text":"水"}`
	m, snap, _, dispatches := runMemoryChatWithZone(t, preference, true, "UTC", memoryTurn{
		text: "完整正文",
		calls: []provider.ToolProposal{
			scheduleCall(scheduleArgs),
			memoryCall(noteArgs),
			nextStepsCall(`{"steps":["确认这条记忆"]}`),
		},
		stop: "tool_calls",
	})
	if dispatches != 0 {
		t.Fatalf("proposal tools dispatched %d times", dispatches)
	}
	conversation := snap.Conversation
	schedule, ok := m.PendingSchedule(conversation.ID, conversation.SelectionRevision)
	if !ok || schedule.ID == "" {
		t.Fatal("missing schedule slot")
	}
	state, err := m.TaskState(t.Context(), conversation.ID, conversation.SelectionRevision)
	if err != nil || len(state.Candidates) != 1 || state.NextSteps == nil {
		t.Fatalf("missing sibling slots: memory=%d next=%#v err=%v", len(state.Candidates), state.NextSteps, err)
	}

	m.DismissSchedule(conversation.ID, schedule.ID)
	state, err = m.TaskState(t.Context(), conversation.ID, conversation.SelectionRevision)
	if err != nil || len(state.Candidates) != 1 || state.NextSteps == nil {
		t.Fatalf("dismissing schedule removed sibling slots: memory=%d next=%#v err=%v", len(state.Candidates), state.NextSteps, err)
	}
}
