// Package extensions provides a fail-closed evaluation boundary for optional
// MCP tools, skill loaders, and Pi adapters, routing every invocation through
// the shared permissions.Evaluator and context cancellation path (Phase 3).
package extensions

import (
	"context"
	"sync"

	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/permissions"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/tools"
)

// Kind identifies which optional extension class is being evaluated.
type Kind string

const (
	KindMCP       Kind = "mcp"
	KindSkill     Kind = "skill"
	KindPiAdapter Kind = "pi_adapter"
)

// Extension describes one optional third-party capability behind a fail-closed flag.
type Extension struct {
	ID         string
	Kind       Kind
	Name       string
	Capability tools.Capability
	Enabled    bool
	Execute    func(ctx context.Context, input []byte) (string, error)
}

// InvokeRequest carries trusted run/bot identity for one extension call.
type InvokeRequest struct {
	ExtensionID    string
	CallID         string
	RunID          string
	ConversationID string
	BotID          string
	Trigger        storage.RunTrigger
	ArgumentDigest string
	Input          []byte
}

// Registry holds optional extensions; all extensions start disabled unless explicitly enabled.
type Registry struct {
	mu   sync.RWMutex
	exts map[string]*Extension
}

// NewRegistry creates an empty fail-closed extension registry.
func NewRegistry() *Registry {
	return &Registry{exts: make(map[string]*Extension)}
}

// Register adds an extension in disabled state by default.
func (r *Registry) Register(ext Extension) {
	ext.Enabled = false
	r.mu.Lock()
	r.exts[ext.ID] = &ext
	r.mu.Unlock()
}

// SetEnabled explicitly enables or disables a registered extension.
func (r *Registry) SetEnabled(id string, enabled bool) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	ext, ok := r.exts[id]
	if !ok {
		return apperr.New(apperr.CodeUnsupportedCapability, "extension.not_found")
	}
	ext.Enabled = enabled
	return nil
}

// Invoke enforces enabled state, live policy evaluation, and cancellation before dispatch.
func (r *Registry) Invoke(ctx context.Context, eval *permissions.Evaluator, req InvokeRequest) (string, permissions.Decision, error) {
	if ctx.Err() != nil {
		return "", permissions.Decision{Outcome: permissions.DecisionDeny, Reason: "cancelled"}, apperr.New(apperr.CodeRunCancelled, "run.cancelled")
	}
	r.mu.RLock()
	ext, ok := r.exts[req.ExtensionID]
	var copyExt Extension
	if ok {
		copyExt = *ext
	}
	r.mu.RUnlock()

	if !ok || !copyExt.Enabled || copyExt.Execute == nil {
		return "", permissions.Decision{Outcome: permissions.DecisionDeny, Reason: "extension_disabled"}, apperr.New(apperr.CodeUnsupportedCapability, "extension.disabled")
	}
	if eval == nil {
		return "", permissions.Decision{Outcome: permissions.DecisionDeny, Reason: "evaluator_missing"}, apperr.New(apperr.CodeToolDenied, "permissions.evaluator_missing")
	}

	decision, err := eval.Evaluate(ctx, permissions.EvalRequest{
		CallID:         req.CallID,
		RunID:          req.RunID,
		ConversationID: req.ConversationID,
		BotID:          req.BotID,
		Trigger:        req.Trigger,
		Capability:     copyExt.Capability,
		ArgumentDigest: req.ArgumentDigest,
	})
	if err != nil {
		return "", decision, err
	}
	if decision.Outcome != permissions.DecisionAllow {
		return "", decision, apperr.New(apperr.CodeToolDenied, "extension.permission_required")
	}
	if ctx.Err() != nil {
		return "", decision, apperr.New(apperr.CodeRunCancelled, "run.cancelled")
	}

	out, err := copyExt.Execute(ctx, req.Input)
	if ctx.Err() != nil {
		return "", decision, apperr.New(apperr.CodeRunCancelled, "run.cancelled")
	}
	return out, decision, err
}
