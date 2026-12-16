package provider

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/storage"
)

func TestOfflineCounterOverrideAndFallback(t *testing.T) {
	a := NewOpenAIAdapter(OpenAIConfig{ID: "test"})
	spec, err := a.ResolveModel(t.Context(), "custom")
	if err != nil || spec.TokenCounter != "estimate" {
		t.Fatal(err)
	}
	var text strings.Builder
	for i := range 100 {
		fmt.Fprintf(&text, "第%d轮：核对入库批次、更新货架编号，完成后只回复最新的编号。\n", i+1)
	}
	for enc, want := range map[string]int{"estimate": 2248, "cl100k_base": 2900, "o200k_base": 2400} {
		spec.TokenCounter = enc
		n, err := a.EstimateTokens(t.Context(), Request{Model: spec, Instructions: text.String()})
		if err != nil || n != want+4 {
			t.Fatalf("encoding %s count=%d want=%d", enc, n, want+4)
		}
	}
}

func TestOfflineTokensByEncoding(t *testing.T) {
	a := NewOpenAIAdapter(OpenAIConfig{ID: "offline"})
	var text strings.Builder
	for i := range 100 {
		fmt.Fprintf(&text, "conv_%08x-5a21-415f-815b-%012x\n", i*8923657, i*772307441)
	}
	for _, tc := range []struct {
		model, enc string
		want       int
	}{
		{"gpt-4o-mini", "o200k_base", 2537},
		{"openai/gpt-4.1-2025-04-14", "o200k_base", 2537},
		{"gpt-4", "cl100k_base", 2531},
		{"unknown-gpt-4", "estimate", 2100},
	} {
		t.Run(tc.model, func(t *testing.T) {
			t.Parallel()
			spec, err := a.ResolveModel(t.Context(), tc.model)
			if err != nil || spec.TokenCounter != tc.enc {
				t.Fatal("wrong offline encoding", err)
			}
			req := Request{Model: spec, Messages: []TurnMessage{{Role: storage.RoleUser, Content: text.String()}}}
			for range 3 {
				n, err := a.EstimateTokens(t.Context(), req)
				if err != nil || n != tc.want+4 {
					t.Fatalf("count=%d expected=%d err=%v", n, tc.want+4, err)
				}
			}
			req.Messages[0].ToolCalls = []ToolProposal{{CallID: "id", ToolName: "check", ArgumentsJSON: []byte("{}")}}
			req.Tools = []ToolDefinition{{Name: "check", SchemaJSON: []byte("{}")}}
			n, err := a.EstimateTokens(t.Context(), req)
			if err != nil || n <= tc.want+18 {
				t.Fatal("tool overhead missing")
			}
			ctx, cancel := context.WithCancel(t.Context())
			cancel()
			if _, err = a.EstimateTokens(ctx, req); err == nil {
				t.Fatal("cancelled calculation continued")
			}
		})
	}
}
