package provider

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

// CheckToolCalls verifies both halves of a tool exchange against the selected
// adapter. It never runs a tool or uses a conversation, Bot or search service.
func CheckToolCalls(ctx context.Context, a Adapter, spec ModelSpec) error {
	const name = "kipivo_check"
	failed := apperr.New(apperr.CodeUnsupportedCapability, "provider.tools_check_failed")
	spec.Capabilities.ToolCalls = true // This copy is scoped to the probe.
	limit := 512
	if cap := spec.Capabilities.MaxOutputTokens; cap > 0 {
		limit = min(limit, cap)
	}
	req := Request{
		Model: spec, MaxOutputTokens: limit,
		Messages: []TurnMessage{{Role: storage.RoleUser, Content: "调用一次 kipivo_check，参数为 {}。收到工具结果后，仅原样输出返回的校验码，不加引号或解释。"}},
		Tools:    []ToolDefinition{{Name: name, Description: "返回本次测试的校验码。", SchemaJSON: []byte(`{"type":"object","properties":{},"additionalProperties":false}`)}},
	}
	var call *ToolProposal
	out := a.Stream(ctx, req, func(e StreamEvent) error {
		if e.Kind != StreamEventToolProposal {
			return nil
		}
		t := e.ToolProposal
		var args map[string]json.RawMessage
		if call != nil || t == nil || t.ToolName != name || strings.TrimSpace(t.CallID) == "" || len(t.CallID) > 512 ||
			json.Unmarshal(t.ArgumentsJSON, &args) != nil || args == nil || len(args) != 0 {
			return failed
		}
		call = t
		return nil
	})
	if errors.Is(out.Err, failed) {
		return failed
	}
	if out.Err != nil {
		return out.Err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if call == nil || out.StopReason != "tool_calls" {
		return failed
	}
	// The nonce isn't available in the first request. A text-only response or
	// an endpoint dropping tool results cannot pass by echoing the prompt.
	var nonce [6]byte
	rand.Read(nonce[:])
	code := "KIPIVO-" + hex.EncodeToString(nonce[:])
	req.Messages = append(req.Messages, TurnMessage{Role: storage.RoleAssistant, ToolCalls: []ToolProposal{*call}},
		TurnMessage{ToolCallID: call.CallID, Content: code})
	var answer strings.Builder
	out = a.Stream(ctx, req, func(e StreamEvent) error {
		if e.Kind == StreamEventToolProposal || answer.Len()+len(e.TextDelta) > 128 {
			return failed
		}
		answer.WriteString(e.TextDelta)
		return nil
	})
	if errors.Is(out.Err, failed) {
		return failed
	}
	if out.Err != nil {
		return out.Err
	}
	if out.StopReason != "stop" || strings.TrimSpace(answer.String()) != code {
		return failed
	}
	return ctx.Err()
}
