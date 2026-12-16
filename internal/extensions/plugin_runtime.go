package extensions

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/evanw/esbuild/pkg/api"
	"github.com/google/jsonschema-go/jsonschema"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/piworker"
)

const (
	MaxPluginBytes     = 128 << 10
	MaxPluginArguments = 32 << 10
	maxOutput          = 32 << 10
	// Includes cold worker extraction, signature checks and WASM startup.
	// QuickJS separately interrupts plugin code after 750 ms.
	pluginTimeout = 15 * time.Second
)

var pluginSlots = make(chan struct{}, 4)
var toolName = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_-]{0,47}$`)

type pluginRequest struct {
	Source string          `json:"source"`
	Tool   string          `json:"tool,omitempty"`
	CallID string          `json:"callId,omitempty"`
	Args   json.RawMessage `json:"args,omitempty"`
}
type pluginResponse struct {
	Tools []struct {
		Name        string
		Description string
		Schema      json.RawMessage
	}
	Text string
}

func pluginError(key string) error {
	return apperr.New(apperr.CodeUnsupportedCapability, "plugin."+key)
}

// Discovery and each invocation use a fresh process and QuickJS VM. Source,
// parameters and results only travel through private pipes, never argv or logs.
func runPlugin(ctx context.Context, req pluginRequest) (pluginResponse, error) {
	var empty pluginResponse
	if len(req.Source) == 0 || len(req.Source) > MaxPluginBytes || !utf8.ValidString(req.Source) ||
		strings.IndexByte(req.Source, 0) >= 0 || len(req.Args) > MaxPluginArguments || len(req.CallID) > 4096 {
		return empty, pluginError("invalid_input")
	}
	ctx, cancel := context.WithTimeout(ctx, pluginTimeout)
	defer cancel()
	select {
	case pluginSlots <- struct{}{}:
		defer func() { <-pluginSlots }()
	case <-ctx.Done():
		return empty, ctx.Err()
	}
	if err := ctx.Err(); err != nil {
		return empty, err
	}
	// Transform a single in-memory module. No bundling, import resolution,
	// tsconfig discovery or macros. Only the guest loader may resolve imports.
	compiled := api.Transform(req.Source, api.TransformOptions{
		Loader: api.LoaderTS, Format: api.FormatESModule, Target: api.ES2022,
		TsconfigRaw: `{"compilerOptions":{"verbatimModuleSyntax":true}}`,
		LogLevel:    api.LogLevelSilent,
	})
	if len(compiled.Errors) != 0 || len(compiled.Code) > 4*MaxPluginBytes {
		return empty, pluginError("runtime_failed")
	}
	req.Source = string(compiled.Code)
	cmd, err := piworker.Command(ctx)
	if err != nil {
		return empty, pluginError("worker_unavailable")
	}
	data, err := json.Marshal(struct {
		Protocol int           `json:"protocol"`
		Plugin   pluginRequest `json:"plugin"`
	}{piworker.PluginVersion(), req})
	if err != nil {
		return empty, pluginError("invalid_input")
	}
	// Keep the short-lived plugin process in interpreter mode.
	cmd.Env = append(cmd.Env, "BUN_JSC_useJIT=0")
	cmd.Stdin = bytes.NewReader(append(data, '\n'))
	pipe, err := cmd.StdoutPipe()
	if err != nil || cmd.Start() != nil {
		return empty, pluginError("worker_unavailable")
	}
	const limit = 512 << 10
	raw, readErr := io.ReadAll(io.LimitReader(pipe, limit+1))
	if len(raw) > limit || readErr != nil {
		cancel()
	}
	waitErr := cmd.Wait()
	if err := ctx.Err(); err != nil {
		return empty, err
	}
	var frame struct {
		Type   string
		Result pluginResponse
	}
	if waitErr != nil || readErr != nil || json.Unmarshal(raw, &frame) != nil || frame.Type != "plugin" ||
		len(frame.Result.Tools) == 0 || len(frame.Result.Tools) > 16 || len(frame.Result.Text) > maxOutput {
		return empty, pluginError("runtime_failed")
	}
	return frame.Result, nil
}

// Tool schemas leave the VM and are used by Pi and providers. Only admit
// bounded JSON data, with no external references, dynamic keys or regexes.
func validatedSchema(raw []byte) (*jsonschema.Resolved, error) {
	var node map[string]any
	var schema jsonschema.Schema
	if len(raw) > 8192 || json.Unmarshal(raw, &node) != nil || node["type"] != "object" || !safeSchema(node, 0) || json.Unmarshal(raw, &schema) != nil {
		return nil, pluginError("invalid_schema")
	}
	resolved, err := schema.Resolve(nil)
	if err != nil {
		return nil, pluginError("invalid_schema")
	}
	return resolved, nil
}
func safeSchema(node map[string]any, depth int) bool {
	if depth > 8 || len(node) == 0 {
		return false
	}
	for key, value := range node {
		switch key {
		case "type":
			switch value {
			case "object", "array", "string", "number", "integer", "boolean":
			default:
				return false
			}
		case "description", "title":
			if _, ok := value.(string); !ok {
				return false
			}
		case "properties":
			props, ok := value.(map[string]any)
			if !ok || len(props) > 64 {
				return false
			}
			for key, item := range props {
				sub, _ := item.(map[string]any)
				if !toolName.MatchString(key) || key == "constructor" || key == "prototype" || !safeSchema(sub, depth+1) {
					return false
				}
			}
		case "items":
			sub, _ := value.(map[string]any)
			if !safeSchema(sub, depth+1) {
				return false
			}
		case "anyOf":
			values, ok := value.([]any)
			if !ok || len(values) == 0 || len(values) > 16 {
				return false
			}
			for _, item := range values {
				sub, _ := item.(map[string]any)
				if !safeSchema(sub, depth+1) {
					return false
				}
			}
		case "required", "enum":
			values, ok := value.([]any)
			if !ok || len(values) > 64 {
				return false
			}
			for _, item := range values {
				if _, ok := item.(string); !ok {
					return false
				}
			}
		case "additionalProperties":
			if value != false {
				return false
			}
		case "minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems":
			if _, ok := value.(float64); !ok {
				return false
			}
		case "const", "default":
			switch value.(type) {
			case bool, float64, string:
			default:
				return false
			}
		default:
			return false
		}
	}
	return true
}

func validPluginArgs(schema *jsonschema.Resolved, data []byte) bool {
	var args map[string]any
	return len(data) <= MaxPluginArguments && json.Unmarshal(data, &args) == nil && args != nil && schema.Validate(args) == nil
}
