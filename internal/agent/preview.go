package agent

import (
	"context"
	"slices"
	"strings"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/skills"
	"kipivo.local/kipivo/internal/storage"
)

func (m *Manager) buildRequest(bg context.Context, requestID, conversationID string, bot storage.Bot, modelSpec provider.ModelSpec, adapter provider.Adapter, branch []storage.Message, trigger storage.RunTrigger) (requestPlan, error) {
	w, err := m.openAdvice(bg)
	if err != nil {
		return requestPlan{}, err
	}
	defer w.Close()
	return m.planRequest(bg, w, requestScope{}, requestID, conversationID, bot, modelSpec, adapter, branch, trigger)
}

func (m *Manager) planRequest(bg context.Context, w *piworker.Session, scope requestScope, requestID, conversationID string, bot storage.Bot, modelSpec provider.ModelSpec, adapter provider.Adapter, branch []storage.Message, trigger storage.RunTrigger) (requestPlan, error) {
	reg := m.modelRegistry(modelSpec)
	var allowedTools []provider.ToolDefinition
	if reg != nil {
		available, err := m.registryFor(bg, bot.ID, requestID, reg, trigger)
		if err != nil {
			return requestPlan{}, err
		}
		allowedTools = slices.DeleteFunc(available.Definitions(), func(t provider.ToolDefinition) bool { return t.Name == proposalTool || t.Name == memoryTool })
	}
	if trigger == storage.TriggerInteractive {
		partners := slices.ContainsFunc(allowedTools, func(t provider.ToolDefinition) bool { return isDelegation(t.Name) })
		scope.Tools = toolCapabilities(reg, partners)
	} else {
		scope = requestScope{}
	}

	plan, err := planForBranch(bg, m.store.Conversations(), conversationID, branch)
	if err != nil {
		return requestPlan{}, err
	}
	mems, err := m.store.Memories().ListByBot(bg, bot.ID)
	if err != nil {
		return requestPlan{}, err
	}
	files, err := m.store.Attachments().ListByConversation(bg, conversationID)
	if err != nil {
		return requestPlan{}, err
	}
	files = slices.DeleteFunc(files, func(att storage.Attachment) bool { return att.BotID != bot.ID })
	bot.Instructions = strings.TrimSpace(bot.Instructions)
	core, err := pinnedRequest(ContextInput{RequestID: requestID, Bot: bot, Model: modelSpec, Branch: branch, AllowedTools: allowedTools})
	if err != nil {
		return requestPlan{}, err
	}
	core.Snapshot.BotRevision = bot.Revision
	core, views, err := selectLayers(bg, w, adapter.EstimateTokens, core, plan, mems, files, scope)
	if err != nil {
		return requestPlan{}, err
	}
	history, err := requestHistory(bg, m.store.Runs(), branch)
	if err != nil {
		return requestPlan{}, err
	}
	req, err := fitContext(bg, w, withHistory(core, history), adapter.EstimateTokens, core.Snapshot.InputCapacity, nil)
	if err != nil {
		return requestPlan{}, err
	}
	result, err := m.planSummary(bg, w, adapter, bot, history, req)
	if err != nil {
		return requestPlan{}, err
	}
	result.views = views
	return result, nil
}

type ContextPreview struct {
	Counter           string `json:"counter,omitempty"`
	PlanView          string `json:"planView,omitempty"`
	InputCapacity     int    `json:"inputCapacity"`
	MemoryOmitted     int    `json:"memoryOmitted"`
	AttachmentOmitted int    `json:"attachmentOmitted"`
	AttachmentTrimmed int    `json:"attachmentTrimmed"`
	Summarized        int    `json:"summarized"`
	SummaryPending    bool   `json:"summaryPending"`
	ExpandedPrompt    string `json:"expandedPrompt,omitempty"`
	Instructions      string `json:"instructions"`
	Retained          int    `json:"retained"`
	Omitted           int    `json:"omitted"`
	EstimatedTokens   int    `json:"estimatedTokens"`
	Window            int    `json:"window"`
}

func (m *Manager) Preview(ctx context.Context, id, providerID, modelID, draft string) (ContextPreview, error) {
	return m.preview(ctx, id, providerID, modelID, draft, "", false)
}

func (m *Manager) PreviewChat(ctx context.Context, id, providerID, modelID, draft, zone string) (ContextPreview, error) {
	return m.preview(ctx, id, providerID, modelID, draft, zone, true)
}

func (m *Manager) preview(ctx context.Context, id, providerID, modelID, draft, zone string, composer bool) (ContextPreview, error) {
	var out ContextPreview
	adapter, ok := m.getAdapter(providerID)
	if !ok {
		return out, apperr.New(apperr.CodeProviderUnavailable, "provider.not_configured")
	}
	spec, err := adapter.ResolveModel(ctx, modelID)
	if err != nil {
		return out, err
	}
	snap, err := chat.NewService(m.store).GetConversation(ctx, id)
	if err != nil {
		return out, err
	}
	bot, err := m.store.Bots().Get(ctx, snap.Conversation.BotID)
	if err != nil {
		return out, err
	}
	w, err := m.openAdvice(ctx)
	if err != nil {
		return out, err
	}
	defer w.Close()
	var skill skills.Selection
	if !addressed(strings.TrimSpace(draft)) {
		lib := m.store.Skills()
		catalog, e := lib.Catalog(ctx, bot.ID, draft, false)
		if e != nil {
			return out, e
		}
		skill, err = lib.ResolveWith(ctx, w, catalog)
		if err != nil {
			return out, err
		}
	}
	if skill.Name != "" {
		bot.Instructions = strings.TrimSpace(bot.Instructions + "\n\n" + skill.Instructions)
		draft = skill.Request
	}
	branch := append(snap.SelectedPath, storage.Message{Role: storage.RoleUser, Parts: []storage.MessagePart{{Kind: storage.PartKindText, Content: strings.TrimSpace(draft)}}})
	scope := requestScope{}
	if composer && skill.Name == "" && eligibleForProposal(draft) {
		scope, err = m.proposalScope(spec, true, zone)
		if err != nil {
			return out, err
		}
	}
	plan, err := m.planRequest(ctx, w, scope, "preview", id, bot, spec, adapter, branch, storage.TriggerInteractive)
	if err != nil {
		return out, err
	}
	req := plan.Request
	retained := len(req.Messages) - 1
	reserve := 0
	if plan.pending != nil {
		req = plan.pending.suffix
		retained = len(req.Messages) - 1
		reserve = plan.pending.reserve
	} else if plan.summarized > 0 {
		retained -= 2 // synthetic summary pair
	}
	tokens, err := adapter.EstimateTokens(ctx, req)
	if err != nil {
		return out, err
	}
	expanded := ""
	if skill.Template {
		expanded = skill.Request
	}
	return ContextPreview{
		Counter: req.Snapshot.Counter, PlanView: req.Snapshot.PlanView, InputCapacity: req.Snapshot.InputCapacity, MemoryOmitted: req.Snapshot.MemoryOmitted,
		AttachmentOmitted: req.Snapshot.AttachmentOmitted, AttachmentTrimmed: req.Snapshot.AttachmentTrimmed,
		ExpandedPrompt: expanded, Instructions: req.Instructions, Retained: retained,
		Omitted: len(branch) - 1 - retained - plan.summarized, Summarized: plan.summarized,
		SummaryPending: plan.pending != nil, EstimatedTokens: tokens + reserve, Window: spec.Capabilities.ContextWindow,
	}, nil
}
