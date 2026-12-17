package agent

import (
	"context"
	"encoding/json"
	"strings"
	"time"
	"unicode/utf8"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

const previewTool = "preview_schedule"
const maxProposalBytes = 24 << 10

// This proposal has no IDs, recipients, credentials, grants, budget, cron,
// command, or confirmation flag. Never register it in the normal tool catalog.
const previewSchema = `{
  "type":"object","additionalProperties":false,"required":["when","action","kind"],
  "properties":{
    "when":{"type":"string"},"action":{"enum":["reminder","clock","prompt"]},
    "text":{"type":"string"},"live":{"type":"boolean"},
    "kind":{"enum":["once","interval","calendar"]},
    "afterSeconds":{"type":"integer","minimum":1},"at":{"type":"string"},
    "intervalSeconds":{"type":"integer","minimum":60},
    "frequency":{"enum":["daily","weekly","monthly"]},"clock":{"type":"string"},
    "weekdays":{"type":"array","items":{"type":"integer","minimum":0,"maximum":6}},
    "monthDay":{"type":"integer","minimum":1,"maximum":31},
    "count":{"type":"integer","minimum":1},"until":{"type":"string"},"endQuote":{"type":"string"},
    "zone":{"type":"string"},"zoneQuote":{"type":"string"}
  }
}`

// SuggestSchedule is opt-in. A closed classification controls whether the
// model receives the one read-only tool. The caller validates its arguments
// before building a preview. No model response can invoke a command.
func (m *Manager) SuggestSchedule(parent context.Context, conversationID, providerID, modelID, draft string, ref time.Time) (string, []byte, error) {
	unavailable := apperr.New(apperr.CodeProviderUnavailable, "schedule.translation_unavailable")
	if conversationID == "" || providerID == "" || providerID == provider.FixtureProviderID || modelID == "" || len(modelID) > 256 || strings.TrimSpace(draft) == "" || !utf8.ValidString(draft) || len(draft) > 16384 || strings.ContainsRune(draft, 0) || addressed(strings.TrimSpace(draft)) || strings.Contains(draft, "conv_") {
		return "", nil, unavailable
	}
	adapter, ok := m.getAdapter(providerID)
	if !ok {
		return "", nil, unavailable
	}
	ctx, cancel := context.WithTimeout(parent, 45*time.Second)
	defer cancel()
	spec, err := adapter.ResolveModel(ctx, modelID)
	if err != nil || spec.ModelID != modelID || spec.ProviderID != providerID || outputReserve(spec.Capabilities) < 1 {
		return "", nil, unavailable
	}
	w, err := openPolicy(ctx)
	if err != nil {
		return "", nil, err
	}
	defer w.Close()
	data, _ := json.Marshal(map[string]string{"draft": draft, "reference": ref.Format(time.RFC3339), "weekday": ref.Weekday().String(), "timezone": ref.Location().String()})
	req := provider.Request{Model: spec, Messages: []provider.TurnMessage{{Role: storage.RoleUser, Content: string(data)}}}
	label, err := m.askIntent(ctx, w, adapter, conversationID, req, "schedule_intent")
	if err != nil {
		return "", nil, err
	}
	switch label = strings.TrimSpace(label); label {
	case "chat", "manage", "clarify", "unsupported":
		return label, nil, nil
	case "create":
	default:
		return "", nil, unavailable
	}
	reply, err := m.askIntent(ctx, w, adapter, conversationID, req, "schedule_preview")
	if err != nil {
		return "", nil, err
	}
	reply = strings.TrimSpace(reply)
	if reply == "clarify" {
		return "clarify", nil, nil
	}
	if strings.HasPrefix(reply, "```json") && strings.HasSuffix(reply, "```") {
		reply = strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(reply, "```json"), "```"))
	}
	return label, []byte(reply), nil
}
