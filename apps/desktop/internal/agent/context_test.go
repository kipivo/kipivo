package agent

import (
	"context"
	"errors"
	"strings"
	"testing"

	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/provider"
	"kipivo.local/desktop/internal/storage"
)

func msg(id string, role storage.MessageRole, text string) storage.Message {
	return storage.Message{
		ID:    id,
		Role:  role,
		Parts: []storage.MessagePart{{MessageID: id, Ordinal: 0, Kind: storage.PartKindText, Content: text}},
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
