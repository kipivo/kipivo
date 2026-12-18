package provider

import "testing"

func TestModelPresetIsReviewableAndDoesNotGrantTools(t *testing.T) {
	preset, ok := ModelPresetFor("gpt-4o-mini")
	if !ok || preset.ContextWindow == 0 || preset.TokenCounter == "" {
		t.Fatalf("missing preset: %+v, %v", preset, ok)
	}
	spec := ApplyModelPreset(ModelSpec{ProviderID: "p", ModelID: preset.ID, DisplayName: preset.ID, CapabilityRevision: "text-fallback", Capabilities: Capabilities{Streaming: true, ContextWindow: 32768}}, preset)
	if spec.Capabilities.ToolCalls {
		t.Fatal("preset granted tool calls without a remote catalog")
	}
	if spec.Capabilities.ContextWindow != preset.ContextWindow || spec.DisplayName != preset.DisplayName {
		t.Fatalf("preset was not applied: %+v", spec)
	}
	if !preset.Streaming {
		t.Fatal("preset should retain streaming support")
	}
}
