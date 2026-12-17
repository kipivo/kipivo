package agent

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

func msg(id string, role storage.MessageRole, text string) storage.Message {
	return storage.Message{
		ID:              id,
		Role:            role,
		CompletionState: storage.CompletionComplete,
		Parts:           []storage.MessagePart{{MessageID: id, Ordinal: 0, Kind: storage.PartKindText, Content: text}},
	}
}

func TestAutoOutputPlansHeadroomWithoutSendingACap(t *testing.T) {
	for _, tc := range []struct{ window, limit, reserve int }{
		{32768, 0, 4096}, {131072, 0, 4096}, {512, 0, 64}, {4096, 0, 512}, {32768, 8192, 8192},
	} {
		caps := provider.Capabilities{ContextWindow: tc.window, MaxOutputTokens: tc.limit}
		if got := resolveInputCapacity(caps); got != tc.window-256-tc.reserve {
			t.Fatalf("window %d, limit %d: capacity %d", tc.window, tc.limit, got)
		}
		req, err := pinnedRequest(ContextInput{Model: provider.ModelSpec{Capabilities: caps}, Branch: []storage.Message{msg("q", storage.RoleUser, "hello")}})
		if err != nil || req.MaxOutputTokens != tc.limit {
			t.Fatalf("output=%d wanted=%d error=%v", req.MaxOutputTokens, tc.limit, err)
		}
	}
}

func TestContextBuilderTrimsOldestTurnsAndRejectsOverflowOrUnsupportedTools(t *testing.T) {
	ctx := context.Background()
	builder := &DefaultContextBuilder{
		Estimate: func(_ context.Context, req provider.Request) (int, error) {
			total := 0
			for _, m := range req.Messages {
				total += len(m.Content)
			}
			return total, nil
		},
	}

	branch := []storage.Message{
		msg("m1", storage.RoleUser, strings.Repeat("a", 40)),
		msg("m2", storage.RoleAssistant, strings.Repeat("b", 40)),
		msg("m3", storage.RoleUser, strings.Repeat("c", 30)),
		msg("m4", storage.RoleAssistant, strings.Repeat("d", 30)),
		msg("m5", storage.RoleUser, strings.Repeat("e", 20)),
	}

	// Budget: ContextWindow 100, ReservedOutput 10, SafetyMargin 10 => inputCap = 80.
	// m5 (20) + m4 (30) + m3 (30) = 80 fits; m2 (40) exceeds => drops m1 & m2.
	req, err := builder.Build(ctx, ContextInput{
		RequestID: "req_1",
		Model: provider.ModelSpec{
			ModelID: "small",
			Capabilities: provider.Capabilities{
				ContextWindow:   100,
				MaxOutputTokens: 10,
			},
		},
		Branch: branch,
		Budget: ContextBudget{ContextWindow: 100, ReservedOutput: 10, SafetyMargin: 10},
	})
	if err != nil {
		t.Fatalf("Build failed: %v", err)
	}
	if len(req.Messages) != 3 || req.Messages[0].Content != branch[2].Parts[0].Content || req.Messages[2].Content != branch[4].Parts[0].Content {
		t.Fatalf("expected contiguous newest suffix [m3, m4, m5], got %d messages", len(req.Messages))
	}

	// Required input alone exceeds capacity => CONTEXT_OVERFLOW.
	_, err = builder.Build(ctx, ContextInput{
		RequestID: "req_overflow",
		Model: provider.ModelSpec{
			ModelID: "tiny",
			Capabilities: provider.Capabilities{
				ContextWindow:   30,
				MaxOutputTokens: 15,
			},
		},
		Branch: []storage.Message{msg("big", storage.RoleUser, strings.Repeat("x", 20))},
		Budget: ContextBudget{ContextWindow: 30, ReservedOutput: 15, SafetyMargin: 5},
	})
	var appErr *apperr.Error
	if !errors.As(err, &appErr) || appErr.Code != apperr.CodeContextOverflow {
		t.Fatalf("expected CONTEXT_OVERFLOW, got %v", err)
	}

	// Tools requested on a model without ToolCalls capability => UNSUPPORTED_CAPABILITY.
	_, err = builder.Build(ctx, ContextInput{
		RequestID: "req_tools",
		Model: provider.ModelSpec{
			ModelID:      "no-tools",
			Capabilities: provider.Capabilities{ContextWindow: 1000, MaxOutputTokens: 100, ToolCalls: false},
		},
		Branch:       []storage.Message{msg("q", storage.RoleUser, "hi")},
		AllowedTools: []provider.ToolDefinition{{Name: "search"}},
	})
	if !errors.As(err, &appErr) || appErr.Code != apperr.CodeUnsupportedCapability {
		t.Fatalf("expected UNSUPPORTED_CAPABILITY, got %v", err)
	}
}

func TestContextKeepsWholeCompletedTurns(t *testing.T) {
	branch := []storage.Message{
		msg("q1", storage.RoleUser, "alpha"), msg("a1", storage.RoleAssistant, "one"),
		msg("q2", storage.RoleUser, "bravo"), msg("a2", storage.RoleAssistant, "two"),
		msg("q3", storage.RoleUser, "now"),
	}
	for _, tc := range []struct {
		name         string
		budget, want int
	}{
		{"exactly two turns", 19, 5},
		{"one token short", 18, 3},
		{"only answer would fit", 10, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b := DefaultContextBuilder{Estimate: func(_ context.Context, req provider.Request) (int, error) {
				n := 0
				for _, m := range req.Messages {
					n += len(m.Content)
				}
				return n, nil
			}}
			req, err := b.Build(t.Context(), ContextInput{Branch: branch, Budget: ContextBudget{ContextWindow: tc.budget + 2, ReservedOutput: 1, SafetyMargin: 1}})
			if err != nil || len(req.Messages) != tc.want || req.Messages[0].Role != storage.RoleUser || req.Messages[tc.want-1].Content != "now" {
				t.Fatal("history was split inside a turn")
			}
		})
	}
	for _, state := range []storage.CompletionState{storage.CompletionPending, storage.CompletionCancelled, storage.CompletionFailed, storage.CompletionInterrupted} {
		t.Run(string(state), func(t *testing.T) {
			branch[3].CompletionState = state
			req, err := (&DefaultContextBuilder{}).Build(t.Context(), ContextInput{Branch: branch, Budget: ContextBudget{ContextWindow: 1024, ReservedOutput: 100}})
			if err != nil || len(req.Messages) != 3 || req.Messages[1].Content != "one" || req.Messages[2].Content != "now" {
				t.Fatal("partial turn entered later model context")
			}
		})
	}
}

func TestToolFollowUpTrimsOnlyHistory(t *testing.T) {
	adapter := provider.NewOpenAIAdapter(provider.OpenAIConfig{ID: "test"})
	call := func(id string) toolExchange {
		return toolExchange{proposal: provider.ToolProposal{CallID: id, ToolName: "lookup", ArgumentsJSON: []byte("{}")}, content: "sample"}
	}
	req := provider.Request{Instructions: "system", Messages: []provider.TurnMessage{
		{Role: storage.RoleUser, Content: "old"}, {Role: storage.RoleAssistant, Content: "reply"},
		{Role: storage.RoleUser, Content: "recent"}, {Role: storage.RoleAssistant, Content: "answer"},
		{Role: storage.RoleUser, Content: "now"},
	}}
	first, err := buildNextToolStepRequest(t.Context(), adapter, req, "", []toolExchange{call("a")}, 2048)
	if err != nil {
		t.Fatal(err)
	}
	full, err := buildNextToolStepRequest(t.Context(), adapter, first, "", []toolExchange{call("b"), call("c")}, 2048)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name string
		skip int
	}{{"all", 0}, {"one older pair", 2}, {"only required exchanges", 4}} {
		t.Run(tc.name, func(t *testing.T) {
			want := full
			want.Messages = want.Messages[tc.skip:]
			budget, _ := adapter.EstimateTokens(t.Context(), want)
			got, err := buildNextToolStepRequest(t.Context(), adapter, first, "", []toolExchange{call("b"), call("c")}, budget)
			if err != nil || !reflect.DeepEqual(got, want) {
				t.Fatal("failed to retain the full active tool sequence with only complete prior turns")
			}
			if tc.skip == 4 {
				_, err = buildNextToolStepRequest(t.Context(), adapter, first, "", []toolExchange{call("b"), call("c")}, budget-1)
				var appErr *apperr.Error
				if !errors.As(err, &appErr) || appErr.Code != apperr.CodeContextOverflow {
					t.Fatal("required exchange was cut to fit")
				}
			}
		})
	}
}

func TestLongHistorySelection(t *testing.T) {
	branch := make([]storage.Message, 0, 2049)
	for range 1024 {
		branch = append(branch, msg("q", storage.RoleUser, "q"), msg("a", storage.RoleAssistant, "a"))
	}
	branch = append(branch, msg("current", storage.RoleUser, "now"))
	for _, tc := range []struct {
		name                       string
		budget, want, maxEstimates int
	}{
		{"no trimming", 2049, 2049, 1},
		{"partial history", 1000, 999, 12},
		{"only current", 1, 1, 12},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			builder := DefaultContextBuilder{Estimate: func(_ context.Context, r provider.Request) (int, error) {
				calls++
				return len(r.Messages), nil
			}}
			req, err := builder.Build(t.Context(), ContextInput{Branch: branch, Budget: ContextBudget{ContextWindow: tc.budget + 2, ReservedOutput: 1, SafetyMargin: 1}})
			if err != nil || len(req.Messages) != tc.want || req.Messages[0].Role != storage.RoleUser || req.Messages[tc.want-1].Content != "now" {
				t.Fatal("wrong history suffix")
			}
			if calls > tc.maxEstimates {
				t.Fatalf("recounted the request %d times", calls)
			}
		})
	}
}
