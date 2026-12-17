package agent

import (
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"strings"
	"time"
	"unicode/utf8"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

const routeTool = "route_message"
const maxProposalBytes = 24 << 10
const scheduleIntentTimeout = 16 * time.Second

// Go admits only the closed route set. The advice worker owns the
// generation schema, examples and multilingual instructions.
func decodeRoute(reply string) (string, []byte, error) {
	raw := strings.TrimSpace(reply)
	if strings.HasPrefix(raw, "```json") && strings.HasSuffix(raw, "```") {
		raw = strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(raw, "```json"), "```"))
	}
	var decision map[string]jsontext.Value
	var route string
	invalid := apperr.New(apperr.CodeUnsupportedCapability, "schedule.invalid_decision")
	err := json.Unmarshal([]byte(raw), &decision)
	if json.Unmarshal(decision["route"], &route) != nil {
		return "", nil, invalid
	}
	preview := decision["preview"]
	// A recognizable but incomplete creation request must remain editable.
	// Never turn it into a second, ordinary chat dispatch.
	if route == "create" {
		if err != nil || len(decision) != 2 || preview.Kind() != '{' {
			return "create", nil, invalid
		}
		return "create", preview, nil
	}
	if err == nil && len(decision) == 1 {
		switch route {
		case "chat", "web", "manage", "clarify", "unsupported":
			return route, nil, nil
		}
	}
	return "", nil, invalid
}

// SuggestSchedule makes a single isolated request. Provider and model here
// identify the classifier, never the destination of a scheduled action.
func (m *Manager) SuggestSchedule(parent context.Context, conversationID, providerID, modelID, draft string, ref time.Time) (string, []byte, error) {
	unavailable := apperr.New(apperr.CodeProviderUnavailable, "schedule.translation_unavailable")
	if conversationID == "" || providerID == "" || providerID == provider.FixtureProviderID || modelID == "" || len(modelID) > 256 || strings.TrimSpace(draft) == "" || !utf8.ValidString(draft) || len(draft) > 16384 || strings.ContainsRune(draft, 0) || addressed(strings.TrimSpace(draft)) || strings.Contains(draft, "conv_") {
		return "", nil, unavailable
	}
	adapter, ok := m.getAdapter(providerID)
	if !ok {
		return "", nil, unavailable
	}
	ctx, cancel := context.WithTimeout(parent, scheduleIntentTimeout)
	defer cancel()
	spec, err := adapter.ResolveModel(ctx, modelID)
	if err != nil || spec.ModelID != modelID || spec.ProviderID != providerID || outputReserve(spec.Capabilities) < 1 {
		return "", nil, unavailable
	}
	w, err := m.openAdvice(ctx)
	if err != nil {
		return "", nil, err
	}
	defer w.Close()
	data, _ := json.Marshal(map[string]string{"draft": draft, "reference": ref.Format(time.RFC3339), "weekday": ref.Weekday().String(), "timezone": ref.Location().String()})
	req := provider.Request{Model: spec, Messages: []provider.TurnMessage{{Role: storage.RoleUser, Content: string(data)}}}
	reply, err := m.askIntent(ctx, w, adapter, conversationID, req, "schedule_intent")
	if err != nil {
		return "", nil, err
	}
	return decodeRoute(reply)
}
