package agent

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"path"
	"strings"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/skills"
	"kipivo.local/kipivo/internal/tools"
)

// The catalog advertises metadata. Reading the instructions and each reference
// goes through the same Go approval boundary as any other dynamic tool.
func skillReader(lib skills.Library, bot string, info skills.Info) tools.ToolSpec {
	hash := sha256.Sum256([]byte(info.Activation + "/" + info.Version))
	name := fmt.Sprintf("read_skill_%x_%.34s", hash[:9], info.Name)
	capability := tools.Capability(name)
	denied := apperr.New(apperr.CodeToolDenied, "skill.unavailable")
	return tools.ToolSpec{
		Name: name, Capability: capability, MaxOutputBytes: 72 << 10,
		Description: fmt.Sprintf("%s. %s", info.Name, info.Description),
		SchemaJSON:  []byte(`{"type":"object","properties":{"path":{"type":"string","description":"SKILL.md or one exact path from this skill's file list"}},"required":["path"],"additionalProperties":false}`),
		Validate: func(data []byte) (tools.ValidatedCall, error) {
			var args map[string]string
			if len(data) > 2048 || json.Unmarshal(data, &args) != nil || len(args) != 1 {
				return tools.ValidatedCall{}, denied
			}
			file := args["path"]
			if file != "SKILL.md" && (!strings.HasPrefix(file, "references/") && !strings.HasPrefix(file, "templates/") && !strings.HasPrefix(file, "assets/") || path.Clean(file) != file || len(file) > 200 || strings.ContainsAny(file, "\\:\n\r\x00")) {
				return tools.ValidatedCall{}, denied
			}
			return tools.ValidatedCall{ToolName: name, Capability: capability, ArgumentDigest: fmt.Sprintf("%x", sha256.Sum256(data)), CanonicalJSON: data, DisplaySummary: info.Name + " · " + file, Destination: "本地技能"}, nil
		},
		Dispatch: func(ctx context.Context, call tools.ValidatedCall) (tools.ToolResult, error) {
			var args map[string]string
			if json.Unmarshal(call.CanonicalJSON, &args) != nil {
				return tools.ToolResult{}, denied
			}
			content, err := lib.ReadForModel(ctx, bot, info, args["path"])
			if err != nil {
				return tools.ToolResult{}, denied
			}
			return tools.ToolResult{Content: content, SkillActivation: info.Activation}, nil
		},
	}
}
