// Package permissions implements scoped grant matching, approval resolution,
// and live revocation checks for tool calls (see docs/permissions.md).
package permissions

import (
	"context"
	"sync"
	"time"

	"github.com/google/uuid"
	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/tools"
)

// CurrentPolicyVersion is stamped onto grants so incompatible policy upgrades
// automatically require fresh consent.
const CurrentPolicyVersion = 1

// Scope identifies how broadly a grant applies.
type Scope string

const (
	ScopeCall         Scope = "call"
	ScopeRun          Scope = "run"
	ScopeConversation Scope = "conversation"
	ScopeBot          Scope = "bot"
)

// DecisionOutcome is the authoritative Go policy verdict before tool dispatch.
type DecisionOutcome string

const (
	DecisionAllow   DecisionOutcome = "allow"
	DecisionAsk     DecisionOutcome = "ask"
	DecisionDeny    DecisionOutcome = "deny"
	DecisionBlocked DecisionOutcome = "blocked"
)

// ApprovalChoice is a user-selected approval action from the inline prompt.
type ApprovalChoice string

const (
	ChoiceAllowOnce ApprovalChoice = "allow_once"
	ChoiceAllowRun  ApprovalChoice = "allow_run"
	ChoiceAllowBot  ApprovalChoice = "allow_bot"
	ChoiceDeny      ApprovalChoice = "deny"
)

// Grant records one explicit user authorization bound to Bot, trigger, scope, and capability.
type Grant struct {
	ID             string
	BotID          string
	Trigger        storage.RunTrigger
	Capability     tools.Capability
	Scope          Scope
	ScopeID        string
	ArgumentDigest string
	PolicyVersion  int
	ConsumedAt     *time.Time
	ExpiresAt      *time.Time
	RevokedAt      *time.Time
	CreatedAt      time.Time
}

// EvalRequest describes a validated tool invocation awaiting a live permission verdict.
type EvalRequest struct {
	CallID         string
	RunID          string
	ConversationID string
	BotID          string
	Trigger        storage.RunTrigger
	Capability     tools.Capability
	ArgumentDigest string
	PolicyVersion  int
}

// Decision summarizes the policy verdict and matching grant (when allowed).
type Decision struct {
	Outcome DecisionOutcome
	GrantID string
	Scope   Scope
	Reason  string
}

// ResolveInput records an explicit user choice for a pending approval.
type ResolveInput struct {
	CallID         string
	RunID          string
	ConversationID string
	BotID          string
	Trigger        storage.RunTrigger
	Capabilities   []tools.Capability
	ArgumentDigest string
	Choice         ApprovalChoice
}

// GrantStore persists and serializes grants and revocations.
type GrantStore interface {
	ListActive(ctx context.Context, botID string, trigger storage.RunTrigger, capability tools.Capability) ([]Grant, error)
	Create(ctx context.Context, g Grant) error
	ConsumeCallGrant(ctx context.Context, grantID string, now time.Time) (bool, error)
	RevokeBotCapability(ctx context.Context, botID string, trigger storage.RunTrigger, capability tools.Capability, now time.Time) error
}

// MemoryGrantStore is a thread-safe in-memory GrantStore for tests and run-scoped grants.
type MemoryGrantStore struct {
	mu     sync.Mutex
	grants map[string]Grant
}

var _ GrantStore = (*MemoryGrantStore)(nil)

// NewMemoryGrantStore creates an empty in-memory grant store.
func NewMemoryGrantStore() *MemoryGrantStore {
	return &MemoryGrantStore{grants: make(map[string]Grant)}
}

func (s *MemoryGrantStore) ListActive(_ context.Context, botID string, trigger storage.RunTrigger, capability tools.Capability) ([]Grant, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []Grant
	for _, g := range s.grants {
		if g.BotID == botID && g.Trigger == trigger && g.Capability == capability && g.RevokedAt == nil {
			out = append(out, g)
		}
	}
	return out, nil
}

func (s *MemoryGrantStore) Create(_ context.Context, g Grant) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.grants[g.ID] = g
	return nil
}

func (s *MemoryGrantStore) ConsumeCallGrant(_ context.Context, grantID string, now time.Time) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, ok := s.grants[grantID]
	if !ok || g.RevokedAt != nil || g.ConsumedAt != nil {
		return false, nil
	}
	t := now.UTC()
	g.ConsumedAt = &t
	s.grants[grantID] = g
	return true, nil
}

func (s *MemoryGrantStore) RevokeBotCapability(_ context.Context, botID string, trigger storage.RunTrigger, capability tools.Capability, now time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	t := now.UTC()
	for id, g := range s.grants {
		if g.Scope == ScopeBot && g.BotID == botID && g.Trigger == trigger && g.Capability == capability && g.RevokedAt == nil {
			g.RevokedAt = &t
			s.grants[id] = g
		}
	}
	return nil
}

// Evaluator enforces docs/permissions.md decision order and live revocation checks.
type Evaluator struct {
	store GrantStore
	now   func() time.Time
	mu    sync.Mutex
}

// NewEvaluator creates a policy Evaluator backed by store.
func NewEvaluator(store GrantStore) *Evaluator {
	return &Evaluator{
		store: store,
		now:   func() time.Time { return time.Now().UTC() },
	}
}

// Evaluate checks trusted identity, trigger isolation, and live grants before dispatch.
func (e *Evaluator) Evaluate(ctx context.Context, req EvalRequest) (Decision, error) {
	if req.BotID == "" || req.Capability == "" || req.CallID == "" {
		return Decision{Outcome: DecisionDeny, Reason: "missing_identity"}, apperr.New(apperr.CodeToolDenied, "permissions.invalid_request")
	}
	if req.Trigger != storage.TriggerInteractive && req.Trigger != storage.TriggerScheduled {
		return Decision{Outcome: DecisionDeny, Reason: "invalid_trigger"}, apperr.New(apperr.CodeToolDenied, "permissions.invalid_trigger")
	}
	policyVer := req.PolicyVersion
	if policyVer <= 0 {
		policyVer = CurrentPolicyVersion
	}

	e.mu.Lock()
	defer e.mu.Unlock()

	now := e.now()
	grants, err := e.store.ListActive(ctx, req.BotID, req.Trigger, req.Capability)
	if err != nil {
		return Decision{Outcome: DecisionDeny, Reason: "store_error"}, err
	}

	// Filter to valid, non-expired, matching-policy grants and check scopes in specificity order.
	var callGrant, runGrant, convGrant, botGrant *Grant
	for i := range grants {
		g := grants[i]
		if g.RevokedAt != nil || g.PolicyVersion != policyVer {
			continue
		}
		if g.ExpiresAt != nil && !g.ExpiresAt.After(now) {
			continue
		}
		switch g.Scope {
		case ScopeCall:
			if g.ScopeID == req.CallID && g.ArgumentDigest == req.ArgumentDigest && g.ConsumedAt == nil {
				gc := g
				callGrant = &gc
			}
		case ScopeRun:
			if req.RunID != "" && g.ScopeID == req.RunID {
				gc := g
				runGrant = &gc
			}
		case ScopeConversation:
			if req.ConversationID != "" && g.ScopeID == req.ConversationID {
				gc := g
				convGrant = &gc
			}
		case ScopeBot:
			if g.ScopeID == req.BotID {
				gc := g
				botGrant = &gc
			}
		}
	}

	if callGrant != nil {
		consumed, err := e.store.ConsumeCallGrant(ctx, callGrant.ID, now)
		if err != nil {
			return Decision{Outcome: DecisionDeny, Reason: "consume_failed"}, err
		}
		if consumed {
			return Decision{Outcome: DecisionAllow, GrantID: callGrant.ID, Scope: ScopeCall, Reason: "call_grant"}, nil
		}
	}
	if runGrant != nil {
		return Decision{Outcome: DecisionAllow, GrantID: runGrant.ID, Scope: ScopeRun, Reason: "run_grant"}, nil
	}
	if convGrant != nil {
		return Decision{Outcome: DecisionAllow, GrantID: convGrant.ID, Scope: ScopeConversation, Reason: "conversation_grant"}, nil
	}
	if botGrant != nil {
		return Decision{Outcome: DecisionAllow, GrantID: botGrant.ID, Scope: ScopeBot, Reason: "bot_grant"}, nil
	}

	// Unmatched scheduled runs are blocked immediately and never inherit interactive consent.
	if req.Trigger == storage.TriggerScheduled {
		return Decision{Outcome: DecisionBlocked, Reason: "missing_scheduled_grant"}, nil
	}
	return Decision{Outcome: DecisionAsk, Reason: "interactive_consent_required"}, nil
}

// ResolveApproval records an explicit user approval choice as scoped grant(s).
func (e *Evaluator) ResolveApproval(ctx context.Context, in ResolveInput) error {
	if in.BotID == "" || (in.Trigger != storage.TriggerInteractive && in.Trigger != storage.TriggerScheduled) {
		return apperr.New(apperr.CodeToolDenied, "permissions.invalid_approval")
	}
	if in.Choice == ChoiceDeny {
		return nil
	}
	if len(in.Capabilities) == 0 {
		return apperr.New(apperr.CodeToolDenied, "permissions.missing_capability")
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	now := e.now()

	switch in.Choice {
	case ChoiceAllowOnce:
		if in.CallID == "" || in.ArgumentDigest == "" {
			return apperr.New(apperr.CodeToolDenied, "permissions.missing_call_identity")
		}
		return e.store.Create(ctx, Grant{
			ID:             "grant_" + uuid.NewString(),
			BotID:          in.BotID,
			Trigger:        in.Trigger,
			Capability:     in.Capabilities[0],
			Scope:          ScopeCall,
			ScopeID:        in.CallID,
			ArgumentDigest: in.ArgumentDigest,
			PolicyVersion:  CurrentPolicyVersion,
			CreatedAt:      now,
		})
	case ChoiceAllowRun:
		if in.RunID == "" {
			return apperr.New(apperr.CodeToolDenied, "permissions.missing_run_id")
		}
		for _, cap := range in.Capabilities {
			if err := e.store.Create(ctx, Grant{
				ID:            "grant_" + uuid.NewString(),
				BotID:         in.BotID,
				Trigger:       in.Trigger,
				Capability:    cap,
				Scope:         ScopeRun,
				ScopeID:       in.RunID,
				PolicyVersion: CurrentPolicyVersion,
				CreatedAt:     now,
			}); err != nil {
				return err
			}
		}
		return nil
	case ChoiceAllowBot:
		for _, cap := range in.Capabilities {
			if err := e.store.Create(ctx, Grant{
				ID:            "grant_" + uuid.NewString(),
				BotID:         in.BotID,
				Trigger:       in.Trigger,
				Capability:    cap,
				Scope:         ScopeBot,
				ScopeID:       in.BotID,
				PolicyVersion: CurrentPolicyVersion,
				CreatedAt:     now,
			}); err != nil {
				return err
			}
		}
		return nil
	default:
		return apperr.New(apperr.CodeToolDenied, "permissions.invalid_choice")
	}
}

// RevokeBotCapability immediately revokes automatic Bot grants for one capability
// without affecting other capabilities or triggers.
func (e *Evaluator) RevokeBotCapability(ctx context.Context, botID string, trigger storage.RunTrigger, capability tools.Capability) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.store.RevokeBotCapability(ctx, botID, trigger, capability, e.now())
}
