package mcpclient

import (
	"context"
	"encoding/json"
	"errors"

	"kipivo/internal/mcpclient/internal/jsonx"
)

// ToolInfo is a stdlib-only description of one discovered MCP tool.
type ToolInfo struct {
	Server      string
	Name        string
	ToolID      string
	Description string
	InputSchema map[string]any
}

// ListTools returns all tools exposed by currently initialized MCP servers in
// deterministic server and tool order.
func (m *Manager) ListTools() []ToolInfo {
	snap := m.View()
	if snap == nil || len(snap.Servers) == 0 {
		return nil
	}
	var out []ToolInfo
	for _, sv := range snap.Servers {
		if !sv.Initialized {
			continue
		}
		for _, raw := range sv.Tools {
			name, _ := raw.Val("name").(string)
			if name == "" {
				continue
			}
			desc, _ := raw.Val("description").(string)
			var schema map[string]any
			if inputSchema := raw.Val("inputSchema"); inputSchema != nil {
				if encoded := jsonx.Marshal(inputSchema); len(encoded) > 0 {
					_ = json.Unmarshal(encoded, &schema)
				}
			}
			out = append(out, ToolInfo{
				Server:      sv.Name,
				Name:        name,
				ToolID:      ToolID(sv.Name, name),
				Description: desc,
				InputSchema: schema,
			})
		}
	}
	return out
}

// InvokeTool decodes rawArgs as a JSON object (if non-empty), invokes the MCP
// tool on serverName, and returns the JSON-encoded result.
func (m *Manager) InvokeTool(ctx context.Context, serverName, toolName string, rawArgs json.RawMessage) (string, error) {
	if serverName == "" || toolName == "" {
		return "", errors.New("server and tool name are required")
	}
	var args any
	hasArgs := false
	if len(rawArgs) > 0 {
		parsed, err := jsonx.Parse(rawArgs)
		if err != nil {
			return "", err
		}
		args = parsed
		hasArgs = true
	}
	res, err := m.CallTool(ctx, serverName, toolName, args, hasArgs)
	if err != nil {
		return "", err
	}
	return string(jsonx.Marshal(res)), nil
}
