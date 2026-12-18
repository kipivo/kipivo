package provider

import (
	_ "embed"
	"strings"

	"github.com/pelletier/go-toml/v2"
)

// ModelPreset contains reviewable, non-secret defaults for common model IDs.
// Endpoint metadata and explicit per-model settings override these values.
type ModelPreset struct {
	ID               string `toml:"id"`
	DisplayName      string `toml:"display_name"`
	ContextWindow    int    `toml:"context_window"`
	MaxOutputTokens  int    `toml:"max_output_tokens"`
	ToolCalls        bool   `toml:"tool_calls"`
	Streaming        bool   `toml:"streaming"`
	Vision           bool   `toml:"vision"`
	Reasoning        bool   `toml:"reasoning"`
	StructuredOutput bool   `toml:"structured_output"`
	TokenCounter     string `toml:"token_counter"`
}

type presetFile struct {
	Models []ModelPreset `toml:"models"`
}

//go:embed model_presets.toml
var modelPresetsTOML []byte

var modelPresets = func() map[string]ModelPreset {
	var file presetFile
	if err := toml.Unmarshal(modelPresetsTOML, &file); err != nil {
		panic(err)
	}
	out := make(map[string]ModelPreset, len(file.Models))
	for _, preset := range file.Models {
		if id := strings.TrimSpace(preset.ID); id != "" {
			out[id] = preset
		}
	}
	return out
}()

func ModelPresetFor(id string) (ModelPreset, bool) {
	preset, ok := modelPresets[strings.TrimSpace(id)]
	return preset, ok
}

func ApplyModelPreset(spec ModelSpec, preset ModelPreset) ModelSpec {
	if preset.DisplayName != "" {
		spec.DisplayName = preset.DisplayName
	}
	if preset.ContextWindow > 0 {
		spec.Capabilities.ContextWindow = preset.ContextWindow
	}
	if preset.MaxOutputTokens >= 0 {
		spec.Capabilities.MaxOutputTokens = preset.MaxOutputTokens
	}
	// Presets never grant tool access. Go only enables tools after an
	// authenticated catalog response or an explicit user override.
	spec.Capabilities.Streaming = preset.Streaming
	spec.Capabilities.Vision = preset.Vision
	spec.Capabilities.Reasoning = preset.Reasoning
	spec.Capabilities.StructuredOutput = preset.StructuredOutput
	if preset.TokenCounter != "" {
		spec.TokenCounter = preset.TokenCounter
	}
	if spec.CapabilityRevision == "text-fallback" {
		spec.CapabilityRevision = "preset:" + preset.ID
	}
	return spec
}
