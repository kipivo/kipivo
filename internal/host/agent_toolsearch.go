package host

import (
	"context"
	"encoding/json"
	"strings"
)

// searchOverflowMCPTools searches all MCP tools (including those beyond the
// per-turn static tool budget) by keyword so the model can discover available
// integrations without bloating the static tool schema prefix.
func (b *mcpBridge) searchTools(ctx context.Context, raw json.RawMessage) (string, error) {
	var in struct {
		Query string `json:"query"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return "", errInvalid
	}
	mgr := b.ensureLoaded(ctx)
	if mgr == nil {
		return "[]", nil
	}
	q := strings.ToLower(strings.TrimSpace(in.Query))
	type hit struct {
		Name        string `json:"name"`
		Server      string `json:"server"`
		Description string `json:"description,omitempty"`
	}
	used := map[string]mcpToolRef{}
	var hits []hit
	for _, item := range mgr.ListTools() {
		name := sanitizeMCPToolName(item.ToolID, used)
		used[name] = mcpToolRef{server: item.Server, tool: item.Name}
		if q != "" && !strings.Contains(strings.ToLower(name+" "+item.Description+" "+item.Server), q) {
			continue
		}
		hits = append(hits, hit{
			Name:        name,
			Server:      item.Server,
			Description: strings.TrimSpace(item.Description),
		})
		if len(hits) >= 20 {
			break
		}
	}
	out, err := json.Marshal(hits)
	if err != nil {
		return "[]", nil
	}
	return string(out), nil
}
