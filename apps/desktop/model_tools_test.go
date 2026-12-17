package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

func TestEnableModelTools(t *testing.T) {
	a := testHost(t)
	if err := a.activate(a.windowContext(), preferenceOwner("https://one.invalid", "check-tools")); err != nil {
		t.Fatal(err)
	}
	p := &a.host.providers
	ctx := t.Context()
	repo := p.store.Providers()
	bots, err := p.store.Bots().List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var count atomic.Int32
	var id string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count.Add(1)
		var req struct {
			Model    string
			Messages []struct {
				Role, Content string
				Continuation  string `json:"reasoning_content"`
				CallID        string `json:"tool_call_id"`
			}
			Tools []struct{ Function struct{ Name string } }
			Max   int `json:"max_tokens"`
		}
		if r.Method != http.MethodPost || r.URL.Path != "/chat/completions" ||
			json.NewDecoder(r.Body).Decode(&req) != nil || len(req.Tools) != 1 ||
			req.Tools[0].Function.Name != "kipivo_check" || req.Max < 1 || req.Max > 512 ||
			len(req.Messages) == 0 || req.Messages[0].Role != "user" || !strings.Contains(req.Messages[0].Content, "kipivo_check") {
			t.Error("unexpected probe payload")
			w.WriteHeader(400)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if len(req.Messages) == 1 {
			name := "kipivo_check"
			args := "{}"
			switch req.Model {
			case "ignored":
				fmt.Fprint(w, "data: "+`{"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}`+"\n\n")
				return
			case "forged":
				name = "web_search"
			case "arguments":
				args = "[1]"
			case "unauthorized":
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			fmt.Fprint(w, "data: "+`{"choices":[{"delta":{"reasoning_content":"part-"}}]}`+"\n\n")
			fmt.Fprintf(w, "data: "+`{"choices":[{"delta":{"reasoning_content":"two","tool_calls":[{"index":0,"id":"test","function":{"name":%q,"arguments":%q}}]},"finish_reason":"tool_calls"}]}`+"\n\n", name, args)
			return
		}
		if len(req.Messages) != 3 || req.Messages[1].Role != "assistant" || req.Messages[1].Content != "" || req.Messages[1].Continuation != "part-two" ||
			req.Messages[2].Role != "tool" || req.Messages[2].CallID != "test" || !strings.HasPrefix(req.Messages[2].Content, "KIPIVO-") || strings.Contains(req.Messages[0].Content, req.Messages[2].Content) {
			t.Error("missing isolated synthetic result or tool continuation")
			w.WriteHeader(400)
			return
		}
		code := req.Messages[2].Content
		switch req.Model {
		case "wrong":
			code = "KIPIVO-wrong"
		case "changed":
			if _, err := p.SaveModelSettings(storage.ModelSettings{ProviderID: id, ModelID: req.Model, ContextWindow: 7777}); err != nil {
				t.Error(err)
			}
		case "rotated":
			rec, err := repo.Get(ctx, id)
			if err != nil {
				t.Error(err)
				return
			}
			if _, err = p.SaveProvider(SaveProviderInput{ID: id, DisplayName: "fixture", Endpoint: rec.Endpoint, APIKey: "rotated"}); err != nil {
				t.Error(err)
			}
		}
		fmt.Fprintf(w, "data: "+`{"choices":[{"delta":{"content":%q},"finish_reason":"stop"}]}`+"\n\n", code)
	}))
	defer srv.Close()
	rec, err := p.SaveProvider(SaveProviderInput{DisplayName: "fixture", Endpoint: srv.URL, APIKey: "synthetic"})
	if err != nil {
		t.Fatal(err)
	}
	id = rec.ID
	for _, tc := range []struct {
		model string
		calls int32
	}{
		{"", 0}, {"ignored", 1}, {"forged", 1}, {"arguments", 1}, {"unauthorized", 1}, {"wrong", 2}, {"changed", 2}, {"rotated", 2},
	} {
		before := count.Load()
		if _, err := p.EnableModelTools(ctx, id, tc.model); err == nil || count.Load()-before != tc.calls {
			t.Fatal("failed probe accepted or wrong request count", tc.model, err)
		}
		got, err := repo.ModelSettings(ctx, id, tc.model)
		if tc.model == "changed" {
			if err != nil || got.ContextWindow != 7777 || got.ToolCalls {
				t.Fatal("concurrent edit lost")
			}
		} else if !errors.Is(err, sql.ErrNoRows) {
			t.Fatal("failed probe changed settings", tc.model)
		}
	}
	if _, err := p.EnableModelTools(ctx, provider.FixtureProviderID, "fixture-text"); err == nil {
		t.Fatal("fixture accepted")
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := p.EnableModelTools(cancelled, id, "cancelled"); err == nil {
		t.Fatal("cancelled probe accepted")
	}
	settings := storage.ModelSettings{ProviderID: id, ModelID: "configured", ContextWindow: 99999999, TokenCounter: "estimate"}
	if _, err := p.SaveModelSettings(settings); err != nil {
		t.Fatal(err)
	}
	for _, model := range []string{"configured", "new"} {
		before := count.Load()
		spec, err := p.EnableModelTools(ctx, id, model)
		if err != nil || !spec.Capabilities.ToolCalls || count.Load()-before != 2 {
			t.Fatal("round trip failed", err)
		}
		want := settings
		if model == "new" {
			want = storage.ModelSettings{ProviderID: id, ModelID: model, ContextWindow: 32768}
		}
		want.ToolCalls = true
		if stored, err := repo.ModelSettings(ctx, id, model); err != nil || stored != want {
			t.Fatal("model settings not preserved", err)
		}
	}
	if after, err := p.store.Bots().List(ctx); err != nil || !reflect.DeepEqual(after, bots) {
		t.Fatal("Bot permissions changed")
	}
}
