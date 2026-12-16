package extensions

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"

	"github.com/google/uuid"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/tools"
)

// PluginLibrary is scoped to one profile. Source is read only for review or
// after approval. Chat requests use the reviewed catalog, never executable code.
type PluginLibrary struct{ DB *sql.DB }
type PluginInfo struct {
	Name    string       `json:"name"`
	Version string       `json:"version"`
	Enabled bool         `json:"enabled"`
	Tools   []PluginTool `json:"tools"`
}
type PluginTool struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Schema      string `json:"schema"`
}

var pluginName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$`)

func describe(name, source string, result pluginResponse) (PluginInfo, error) {
	info := PluginInfo{Name: name}
	seen := make(map[string]bool)
	for _, def := range result.Tools {
		if !toolName.MatchString(def.Name) || seen[def.Name] || strings.TrimSpace(def.Description) == "" || len(def.Description) > 1024 {
			return PluginInfo{}, pluginError("invalid_tool")
		}
		seen[def.Name] = true
		if _, err := validatedSchema(def.Schema); err != nil {
			return PluginInfo{}, err
		}
		info.Tools = append(info.Tools, PluginTool{def.Name, def.Description, string(def.Schema)})
	}
	info.Version = pluginVersion(info, source)
	return info, nil
}

func pluginVersion(info PluginInfo, source string) string {
	raw, _ := json.Marshal(PluginInfo{Name: info.Name, Tools: info.Tools})
	return fmt.Sprintf("%x", sha256.Sum256(append(raw, source...)))
}

func InspectPlugin(ctx context.Context, name, source string) (PluginInfo, error) {
	if !pluginName.MatchString(name) {
		return PluginInfo{}, pluginError("invalid_name")
	}
	result, err := runPlugin(ctx, pluginRequest{Source: source})
	if err != nil {
		return PluginInfo{}, err
	}
	return describe(name, source, result)
}

func changedOne(result sql.Result, err error) error {
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return pluginError("conflict")
	}
	return nil
}

func (l PluginLibrary) Install(ctx context.Context, name, source, reviewed, previous string) error {
	info, err := InspectPlugin(ctx, name, source)
	if err != nil {
		return err
	}
	if info.Version != reviewed {
		return pluginError("conflict")
	}
	catalog, _ := json.Marshal(info.Tools)
	if previous == "" {
		return changedOne(l.DB.ExecContext(ctx, "INSERT INTO plugins(name,version,source,tools) VALUES(?,?,?,?) ON CONFLICT DO NOTHING", name, info.Version, source, catalog))
	}
	return changedOne(l.DB.ExecContext(ctx, "UPDATE plugins SET version=?,source=?,tools=? WHERE name=? AND version=?", info.Version, source, catalog, name, previous))
}

func (l PluginLibrary) Bind(ctx context.Context, bot, name, version string, enabled bool) error {
	if !enabled {
		return changedOne(l.DB.ExecContext(ctx, "DELETE FROM bot_plugins WHERE bot_id=? AND name=? AND version=?", bot, name, version))
	}
	return changedOne(l.DB.ExecContext(ctx, `INSERT INTO bot_plugins(bot_id,name,version,activation)
 SELECT ?,name,version,? FROM plugins WHERE name=? AND version=? ON CONFLICT DO NOTHING`, bot, uuid.NewString(), name, version))
}

func (l PluginLibrary) Remove(ctx context.Context, name, version string) error {
	return changedOne(l.DB.ExecContext(ctx, "DELETE FROM plugins WHERE name=? AND version=?", name, version))
}

func (l PluginLibrary) Source(ctx context.Context, name, version string) (string, error) {
	var src string
	if l.DB.QueryRowContext(ctx, "SELECT source FROM plugins WHERE name=? AND version=?", name, version).Scan(&src) != nil {
		return "", pluginError("conflict")
	}
	return src, nil
}

func (l PluginLibrary) List(ctx context.Context, bot string) ([]PluginInfo, error) {
	out, _, err := l.catalog(ctx, bot, false)
	return out, err
}

func (l PluginLibrary) Tools(ctx context.Context, bot string) ([]tools.ToolSpec, error) {
	_, out, err := l.catalog(ctx, bot, true)
	return out, err
}

func (l PluginLibrary) catalog(ctx context.Context, bot string, enabledOnly bool) ([]PluginInfo, []tools.ToolSpec, error) {
	rows, err := l.DB.QueryContext(ctx, `SELECT p.name,p.version,p.tools,coalesce(b.activation,'')
 FROM plugins p LEFT JOIN bot_plugins b ON b.bot_id=? AND b.name=p.name AND b.version=p.version
 WHERE ?=0 OR b.bot_id IS NOT NULL ORDER BY p.name`, bot, enabledOnly)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	list := []PluginInfo{}
	var specs []tools.ToolSpec
	for rows.Next() {
		var info PluginInfo
		var raw []byte
		var activation string
		if err := rows.Scan(&info.Name, &info.Version, &raw, &activation); err != nil {
			return nil, nil, err
		}
		if json.Unmarshal(raw, &info.Tools) != nil {
			return nil, nil, pluginError("invalid_tool")
		}
		info.Enabled = activation != ""
		list = append(list, info)
		if enabledOnly {
			for _, def := range info.Tools {
				spec, err := l.spec(bot, activation, info, def)
				if err != nil {
					return nil, nil, err
				}
				specs = append(specs, spec)
			}
		}
	}
	return list, specs, rows.Err()
}

func (l PluginLibrary) spec(bot, activation string, info PluginInfo, def PluginTool) (tools.ToolSpec, error) {
	schema, err := validatedSchema([]byte(def.Schema))
	if err != nil {
		return tools.ToolSpec{}, err
	}
	// Re-enabling creates a new identity, so pending calls and run grants cannot
	// silently start working again after revocation.
	hash := sha256.Sum256([]byte(activation + "/" + def.Name))
	name := fmt.Sprintf("plugin_%x_%.37s", hash[:9], def.Name)
	deny := apperr.New(apperr.CodeToolDenied, "plugin.unavailable")
	return tools.ToolSpec{
		Name: name, Description: def.Description, SchemaJSON: []byte(def.Schema),
		Capability: tools.Capability(name), Timeout: pluginTimeout, MaxOutputBytes: maxOutput,
		Validate: func(data []byte) (tools.ValidatedCall, error) {
			if !validPluginArgs(schema, data) {
				return tools.ValidatedCall{}, deny
			}
			return tools.ValidatedCall{
				ToolName: name, Capability: tools.Capability(name),
				ArgumentDigest: fmt.Sprintf("%x", sha256.Sum256(data)), CanonicalJSON: data,
				DisplaySummary: info.Name + " · " + def.Name, Destination: "本地插件",
			}, nil
		},
		Dispatch: func(ctx context.Context, call tools.ValidatedCall) (tools.ToolResult, error) {
			var src string
			err := l.DB.QueryRowContext(ctx, `SELECT p.source FROM plugins p JOIN bot_plugins b ON p.name=b.name AND p.version=b.version
 WHERE b.bot_id=? AND b.name=? AND b.version=? AND b.activation=?`, bot, info.Name, info.Version, activation).Scan(&src)
			if err != nil {
				return tools.ToolResult{}, deny
			}
			return invokePlugin(ctx, info, src, def.Name, call.CallID, call.CanonicalJSON)
		},
	}, nil
}

// PreviewPlugin is the offline CLI path for a user-supplied file. It cannot
// resolve an installed plugin, consume a grant or access a workspace.
func PreviewPlugin(ctx context.Context, source, tool string, args []byte) (tools.ToolResult, error) {
	info, err := InspectPlugin(ctx, "preview", source)
	if err != nil {
		return tools.ToolResult{}, err
	}
	for _, def := range info.Tools {
		if def.Name != tool {
			continue
		}
		schema, err := validatedSchema([]byte(def.Schema))
		if err != nil || !validPluginArgs(schema, args) {
			return tools.ToolResult{}, pluginError("invalid_input")
		}
		return invokePlugin(ctx, info, source, tool, "preview", args)
	}
	return tools.ToolResult{}, pluginError("invalid_tool")
}

func invokePlugin(ctx context.Context, info PluginInfo, source, tool, callID string, args []byte) (tools.ToolResult, error) {
	if pluginVersion(info, source) != info.Version {
		return tools.ToolResult{}, pluginError("conflict")
	}
	result, err := runPlugin(ctx, pluginRequest{Source: source, Tool: tool, CallID: callID, Args: args})
	if err != nil {
		return tools.ToolResult{}, err
	}
	actual, err := describe(info.Name, source, result)
	if err != nil || actual.Version != info.Version || result.Text == "" {
		return tools.ToolResult{}, apperr.New(apperr.CodeToolDenied, "plugin.unavailable")
	}
	return tools.ToolResult{Content: result.Text}, nil
}
