package host

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"kipivo/internal/testcore"
)

func TestHostMCPBridgeDiscoversAndCallsRemoteMCPTool(t *testing.T) {
	coreBin := testcore.Binary(t)
	tmp, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	profile := filepath.Join(tmp, "kipivo", "desktop")
	if err := os.MkdirAll(profile, 0o700); err != nil {
		t.Fatal(err)
	}
	project := filepath.Join(tmp, "project")
	if err := os.MkdirAll(project, 0o700); err != nil {
		t.Fatal(err)
	}

	// Minimal Streamable HTTP MCP server exposing one tool "ping".
	var mcpCalled atomic.Int32
	mcpSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete {
			w.WriteHeader(http.StatusOK)
			return
		}
		var req struct {
			JSONRPC string          `json:"jsonrpc"`
			ID      any             `json:"id"`
			Method  string          `json:"method"`
			Params  json.RawMessage `json:"params"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		if req.ID == nil {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Mcp-Session-Id", "mcp-test-session")
		var result any
		switch req.Method {
		case "initialize":
			result = map[string]any{
				"protocolVersion": "2025-03-26",
				"capabilities":    map[string]any{"tools": map[string]any{}},
				"serverInfo":      map[string]any{"name": "demo", "version": "1.0.0"},
			}
		case "tools/list":
			result = map[string]any{
				"tools": []map[string]any{{
					"name":        "ping",
					"description": "Echo a ping message",
					"inputSchema": map[string]any{
						"type": "object",
						"properties": map[string]any{
							"msg": map[string]any{"type": "string"},
						},
						"required": []string{"msg"},
					},
				}},
			}
		case "tools/call":
			mcpCalled.Add(1)
			var p struct {
				Name      string         `json:"name"`
				Arguments map[string]any `json:"arguments"`
			}
			_ = json.Unmarshal(req.Params, &p)
			result = map[string]any{
				"content": []map[string]any{{
					"type": "text",
					"text": fmt.Sprintf("pong:%v", p.Arguments["msg"]),
				}},
			}
		default:
			result = map[string]any{}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"jsonrpc": "2.0",
			"id":      req.ID,
			"result":  result,
		})
	}))
	defer mcpSrv.Close()

	mcpConfig, err := json.Marshal(map[string]any{
		"mcpServers": map[string]any{
			"demo": map[string]any{
				"type": "streamable-http",
				"url":  mcpSrv.URL,
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(profile, "mcp.json"), mcpConfig, 0o600); err != nil {
		t.Fatal(err)
	}

	var llmCalls atomic.Int32
	var sawToolSpec atomic.Bool
	var sawMCPResult atomic.Bool
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var raw bytes.Buffer
		_, _ = raw.ReadFrom(r.Body)
		body := raw.String()
		n := llmCalls.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		if n == 1 {
			if strings.Contains(body, "mcp__demo__ping") {
				sawToolSpec.Store(true)
			}
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_mcp\",\"function\":{\"name\":\"mcp__demo__ping\",\"arguments\":\"{\\\"msg\\\":\\\"hi\\\"}\"}}]}}]}\n\n")
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
			return
		}
		if strings.Contains(body, "pong:hi") && strings.Contains(body, "Untrusted MCP tool output") {
			sawMCPResult.Store(true)
		}
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"mcp answered pong:hi\"}}]}\n\n")
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer llm.Close()

	providersJSON, err := json.Marshal([]storedModel{{
		Profile: Profile{
			ID:              "88888888-8888-4888-8888-888888888888",
			Name:            "MCP Model",
			API:             "openai-completions",
			BaseURL:         llm.URL + "/v1",
			Model:           "gpt-mcp",
			ContextWindow:   32768,
			ReasoningEffort: "off",
		},
		Key: "sk-mcp",
	}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(profile, "providers.json"), providersJSON, 0o600); err != nil {
		t.Fatal(err)
	}

	h := New(Runtime{
		Profile:   profile,
		Core:      coreBin,
		UseCoreWS: true,
	}, Dialogs{
		Pick:    func(context.Context, bool, string) (string, error) { return project, nil },
		Confirm: func(context.Context, string, string, string, string) bool { return true },
	})
	defer h.Close()

	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	state, err := h.Open(ctx)
	if err != nil {
		t.Fatal(err)
	}
	state, err = h.Account(ctx, state.Revision, "local", "en")
	if err != nil {
		t.Fatal(err)
	}
	state, err = h.Choose(ctx, state.Revision, "en")
	if err != nil {
		t.Fatal(err)
	}

	state, err = h.Send(ctx, TurnRequest{
		Revision:  state.Revision,
		Question:  "ping mcp",
		Locale:    "en",
		RequestID: "req-mcp-1",
	}, nil)
	if err != nil {
		t.Fatalf("Send failed: %v", err)
	}
	if !sawToolSpec.Load() {
		t.Fatal("model request did not receive mcp__demo__ping tool spec")
	}
	if mcpCalled.Load() != 1 {
		t.Fatalf("expected MCP server tools/call count 1, got %d", mcpCalled.Load())
	}
	if !sawMCPResult.Load() {
		t.Fatal("second model request did not receive untrusted-wrapped MCP result")
	}
	if len(state.Messages) == 0 || state.Messages[len(state.Messages)-1].Answer != "mcp answered pong:hi" {
		t.Fatalf("unexpected final answer: %+v", state.Messages)
	}
}

func TestMCPToolSchemaPreservesAdditionalPropertiesAndNestedRequired(t *testing.T) {
	freeform := mcpToolSchema(map[string]any{"type": "object"})
	if !freeform.Extra {
		t.Fatal("free-form MCP tool schema should allow additionalProperties")
	}
	strict := mcpToolSchema(map[string]any{
		"type":                 "object",
		"additionalProperties": false,
		"properties": map[string]any{
			"filter": map[string]any{
				"type":     "object",
				"required": []any{"id"},
				"properties": map[string]any{
					"id": map[string]any{"type": "string"},
				},
			},
		},
		"required": []any{"filter"},
	})
	if strict.Extra {
		t.Fatal("explicit additionalProperties:false was ignored")
	}
	if len(strict.Properties["filter"].Required) != 1 || strict.Properties["filter"].Required[0] != "id" {
		t.Fatalf("nested required lost: %+v", strict.Properties["filter"])
	}
}

func TestSanitizeMCPToolName(t *testing.T) {
	used := map[string]mcpToolRef{}
	cases := []struct {
		id   string
		want string
	}{
		{"demo__ping", "mcp__demo__ping"},
		{"tg__oauth/authorize", "mcp__tg__oauth_authorize"},
		{"srv__my.tool name:v1", "mcp__srv__my_tool_name_v1"},
	}
	for _, tc := range cases {
		got := sanitizeMCPToolName(tc.id, used)
		if got != tc.want {
			t.Fatalf("sanitizeMCPToolName(%q) = %q, want %q", tc.id, got, tc.want)
		}
		used[got] = mcpToolRef{server: "s", tool: tc.id}
	}

	// Colliding sanitized names must disambiguate instead of dropping the second tool.
	col := sanitizeMCPToolName("tg__oauth.authorize", used)
	if col == "mcp__tg__oauth_authorize" || len(col) > 64 || !strings.HasPrefix(col, "mcp__tg__oauth_authorize_") {
		t.Fatalf("expected disambiguated name <=64 chars, got %q", col)
	}
	used[col] = mcpToolRef{server: "s", tool: "tg__oauth.authorize"}

	// Overlong names must truncate cleanly to <=64 chars with a deterministic hash suffix.
	longID := "server__" + strings.Repeat("abcdefghij", 8)
	longName := sanitizeMCPToolName(longID, used)
	if len(longName) > 64 {
		t.Fatalf("expected sanitized long name <=64 chars, got len=%d (%q)", len(longName), longName)
	}
	for i := 0; i < len(longName); i++ {
		c := longName[i]
		if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-') {
			t.Fatalf("invalid char %q in sanitized name %q", c, longName)
		}
	}
}
