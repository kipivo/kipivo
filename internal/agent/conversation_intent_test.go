package agent_test

import (
	"context"
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
)

func TestConversationIntentAcceptsOnlyCompleteLabels(t *testing.T) {
	for _, tc := range []struct {
		name   string
		chunks []string
		want   string
	}{
		{"streamed send", []string{"se", "nd\n"}, "send"},
		{"quote", []string{"quote"}, "quote"},
		{"ambiguous", []string{"ask"}, "ask"},
		{"extra instructions", []string{"send", " now"}, ""},
		{"both", []string{"quote\nsend"}, ""},
		{"oversized", []string{"send", strings.Repeat(" ", 40)}, ""},
		{"empty", nil, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := provider.NewFixtureAdapter("configured", provider.WithFixtureChunks(tc.chunks...))
			mgr := agent.NewManager(nil, a)
			got, err := mgr.SuggestConversationIntent(t.Context(), a.ID(), provider.FixtureModelID, "task")
			if tc.want == "" {
				if err == nil || got != "ask" {
					t.Fatal("unexpected suggestion on invalid output")
				}
			} else if err != nil || got != tc.want {
				t.Fatal("missing intent label")
			}
		})
	}
}

func TestConversationIntentNoRequest(t *testing.T) {
	a := provider.NewFixtureAdapter("configured", provider.WithFixtureChunks("send"))
	demo := provider.NewFixtureAdapter("")
	mgr := agent.NewManager(nil, a, demo)
	for _, tc := range []struct{ name, id, task string }{
		{"offline", demo.ID(), "task"},
		{"unknown", "missing", "task"},
		{"empty", a.ID(), " \t"},
		{"address", a.ID(), "@Bot task"},
		{"embedded ID", a.ID(), "about conv_550e8400-e29b-41d4-a716-446655440000"},
		{"too long", a.ID(), strings.Repeat("字", 513)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mode, err := mgr.SuggestConversationIntent(t.Context(), tc.id, provider.FixtureModelID, tc.task)
			if mode != "ask" || err == nil || a.CallCount() != 0 || demo.CallCount() != 0 {
				t.Fatal("ineligible task reached a model")
			}
		})
	}
}

func TestConversationIntentDiscardsPartialReply(t *testing.T) {
	a := provider.NewFixtureAdapter("configured", provider.WithFixtureChunks("send"),
		provider.WithBeforeChunk(func(ctx context.Context, _ int) error {
			if _, ok := ctx.Deadline(); !ok {
				t.Fatal("no inference deadline")
			}
			return nil
		}),
		provider.WithFixtureFailure(apperr.New(apperr.CodeProviderUnavailable, "provider.incomplete_stream")))
	if got, err := agent.NewManager(nil, a).SuggestConversationIntent(t.Context(), a.ID(), provider.FixtureModelID, "task"); got != "ask" || err == nil || a.CallCount() != 1 {
		t.Fatal("accepted a label from a failed stream")
	}
}

type intentStopAdapter struct {
	*provider.FixtureAdapter
	stop string
}

func (a intentStopAdapter) Stream(ctx context.Context, req provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	outcome := a.FixtureAdapter.Stream(ctx, req, emit)
	outcome.StopReason = a.stop
	return outcome
}

func TestConversationIntentRequiresNormalFinish(t *testing.T) {
	for _, tc := range []struct{ name, stop string }{
		{"truncated", "length"},
		{"filtered", "content_filter"},
		{"unexpected tool", "tool_calls"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := intentStopAdapter{provider.NewFixtureAdapter("configured", provider.WithFixtureChunks("send")), tc.stop}
			mode, err := agent.NewManager(nil, a).SuggestConversationIntent(t.Context(), a.ID(), provider.FixtureModelID, "task")
			if mode != "ask" || err == nil || a.CallCount() != 1 {
				t.Fatal("incomplete classification was suggested")
			}
		})
	}
}

type intentBudgetAdapter struct {
	*provider.FixtureAdapter
	window, limit int
}

func (a intentBudgetAdapter) ResolveModel(ctx context.Context, id string) (provider.ModelSpec, error) {
	spec, err := a.FixtureAdapter.ResolveModel(ctx, id)
	spec.Capabilities.ContextWindow = a.window
	spec.Capabilities.MaxOutputTokens = a.limit
	return spec, err
}

func (a intentBudgetAdapter) EstimateTokens(context.Context, provider.Request) (int, error) {
	return 400, nil
}

func TestConversationIntentOutputBudget(t *testing.T) {
	for _, tc := range []struct {
		name                string
		window, limit, want int
	}{
		{"automatic chat output", 32768, 0, 512},
		{"room for reasoning", 8192, 1024, 512},
		{"configured output limit", 8192, 96, 96},
		{"remaining context", 600, 256, 200},
		{"no room", 400, 96, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := intentBudgetAdapter{provider.NewFixtureAdapter("configured", provider.WithFixtureChunks("ask")), tc.window, tc.limit}
			label, err := agent.NewManager(nil, a).SuggestConversationIntent(t.Context(), a.ID(), provider.FixtureModelID, "task")
			if tc.want == 0 {
				if err == nil || a.CallCount() != 0 {
					t.Fatal("attempted inference with no output capacity")
				}
				return
			}
			if req := a.LastRequest(); err != nil || label != "ask" || req == nil || req.MaxOutputTokens != tc.want || a.CallCount() != 1 {
				t.Fatalf("expected one classification with a %d token budget", tc.want)
			}
		})
	}
}
