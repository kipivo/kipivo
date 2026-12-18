package agent

import (
	"context"
	"time"

	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

// RunCapabilities describes what a turn can offer. No value here authorizes
// dispatch. The executor checks the current grant for each validated call.
type RunCapabilities struct {
	Proposals ProposalCapabilities `json:"proposals"`
	Tools     ToolCapabilities     `json:"tools"`
}

type ProposalCapabilities struct {
	Schedule  bool `json:"schedule"`
	Memory    bool `json:"memory"`
	NextSteps bool `json:"nextSteps"`
}

type ToolAccess string

const (
	ToolUnavailable      ToolAccess = "unavailable"
	ToolRequiresApproval ToolAccess = "requires_approval"
	ToolGranted          ToolAccess = "granted"
)

func (a ToolAccess) available() bool { return a == ToolRequiresApproval || a == ToolGranted }

type ToolCapabilities struct {
	WebSearch  ToolAccess `json:"webSearch"`
	WebFetch   ToolAccess `json:"webFetch"`
	Delegation ToolAccess `json:"delegation"`
}

type requestScope struct {
	RunCapabilities
	child bool
	clock time.Time
}

func (in StartRunInput) plainSend() bool {
	return in.Trigger == storage.TriggerInteractive && in.Intent == IntentSend &&
		in.Work == nil && in.detachedBot == "" && in.scheduled == nil && eligibleForProposal(in.Content)
}

// The client can review memory independently of whether it supplied a zone.
// Admission narrows this scope again after resolving skills and addresses.
func (m *Manager) proposalScope(spec provider.ModelSpec, composer bool, zone string) (requestScope, error) {
	if !spec.Capabilities.ToolCalls || spec.ProviderID == provider.FixtureProviderID {
		return requestScope{}, nil
	}
	clock, err := scheduleClock(m.currentTime(), zone)
	if err != nil {
		return requestScope{}, err
	}
	scope := requestScope{clock: clock}
	scope.Proposals = ProposalCapabilities{Schedule: zone != "", Memory: composer, NextSteps: composer}
	return scope, nil
}

func (m *Manager) modelRegistry(spec provider.ModelSpec) *tools.Registry {
	reg, evaluator, executor, _ := m.getToolRuntime()
	if !spec.Capabilities.ToolCalls || evaluator == nil || executor == nil {
		return nil
	}
	return reg
}

func toolCapabilities(reg *tools.Registry, partners bool) ToolCapabilities {
	access := ToolCapabilities{WebSearch: ToolUnavailable, WebFetch: ToolUnavailable, Delegation: ToolUnavailable}
	if reg == nil {
		return access
	}
	if t, ok := reg.Get("web_search"); ok && t.Capability == tools.CapWebSearch {
		access.WebSearch = ToolRequiresApproval
	}
	if t, ok := reg.Get("fetch_content"); ok && t.Capability == tools.CapFetchContent {
		access.WebFetch = ToolRequiresApproval
	}
	if partners {
		access.Delegation = ToolRequiresApproval
	}
	return access
}

// ComposerCapabilities is a local upper bound for a fresh plain send. Reading
// it neither opens Pi nor consumes a call grant. Only persistent interactive
// Bot grants apply here. A one-turn choice belongs to the submitted request.
type ComposerCapabilities struct {
	Model        provider.ModelSpec `json:"model"`
	Capabilities RunCapabilities    `json:"capabilities"`
}

func (m *Manager) ResolveRunCapabilities(ctx context.Context, bot storage.BotView, providerID, modelID, zone string) (ComposerCapabilities, error) {
	var out ComposerCapabilities
	spec, err := m.ResolveModelCapabilities(ctx, providerID, modelID)
	if err != nil {
		return out, err
	}
	scope, err := m.proposalScope(spec, true, zone)
	if err != nil {
		return out, err
	}
	scope.Tools = toolCapabilities(m.modelRegistry(spec), len(bot.PartnerIDs) > 0)
	if scope.Tools.WebSearch == ToolRequiresApproval && bot.WebSearch {
		scope.Tools.WebSearch = ToolGranted
	}
	if scope.Tools.WebFetch == ToolRequiresApproval && bot.FetchContent {
		scope.Tools.WebFetch = ToolGranted
	}
	return ComposerCapabilities{Model: spec, Capabilities: scope.RunCapabilities}, nil
}
