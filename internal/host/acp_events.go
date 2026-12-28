package host

import (
	"context"

	acp "github.com/coder/acp-go-sdk"
)

// Keep delivery serialized with prompt teardown. Report a delivery error to
// ask, even if the resulting process exit also fails the outstanding RPC.
func (a *externalAgent) SessionUpdate(_ context.Context, n acp.SessionNotification) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	p := a.prompt
	if p == nil || p.ctx.Err() != nil || n.SessionId != a.id || p.failure != nil {
		return nil
	}
	if err := p.publish(n.Update); err != nil {
		p.failure = err
		a.kill()
	}
	return nil
}

// Only agent text and numbered tool state are public. Never forward raw
// arguments, outputs, tool titles or agent thoughts to the WebView.
func (p *acpPrompt) publish(update acp.SessionUpdate) error {
	if chunk := update.AgentMessageChunk; chunk != nil && chunk.Content.Text != nil {
		return p.emit(Event{Type: "delta", Text: chunk.Content.Text.Text})
	}
	id, status := acpToolProgress(update)
	if id == "" || len(id) > 1024 {
		return nil
	}
	return p.emit(Event{Type: "step", Kind: "tool", Sequence: p.steps.Sequence(id), Status: acpStepStatus(status)})
}

func acpToolProgress(update acp.SessionUpdate) (acp.ToolCallId, acp.ToolCallStatus) {
	if call := update.ToolCall; call != nil {
		return call.ToolCallId, call.Status
	}
	if change := update.ToolCallUpdate; change != nil {
		status, _ := change.Status.Value()
		return change.ToolCallId, status
	}
	return "", ""
}

func acpStepStatus(status acp.ToolCallStatus) string {
	switch status {
	case acp.ToolCallStatusCompleted:
		return "succeeded"
	case acp.ToolCallStatusFailed:
		return "failed"
	default:
		return "running"
	}
}
