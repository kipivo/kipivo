package host

import (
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
)

func TestBotsCRUDAndValidation(t *testing.T) {
	tmp, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	profile := filepath.Join(tmp, "kipivo", "desktop")
	projDir := filepath.Join(tmp, "project")
	_ = os.MkdirAll(profile, 0o700)
	_ = os.MkdirAll(projDir, 0o700)

	h := New(Runtime{Profile: profile}, Dialogs{
		Pick: func(context.Context, bool, string) (string, error) { return projDir, nil },
	})
	defer h.Close()

	ctx := t.Context()
	st, err := h.Open(ctx)
	if err != nil {
		t.Fatal(err)
	}
	st, err = h.Account(ctx, st.Revision, "local", "en")
	if err != nil {
		t.Fatal(err)
	}

	// Default starter roster has Lead + Reviewer.
	list, err := h.Bots(ctx, st.Revision, BotInput{Action: "list"})
	if err != nil || len(list) != 2 || list[0].ID != "lead" || list[1].ID != "reviewer" {
		t.Fatalf("unexpected default bots: err=%v list=%+v", err, list)
	}

	// Save a custom bot with an optional Telegram channel binding.
	list, err = h.Bots(ctx, st.Revision, BotInput{
		Action:         "save",
		Name:           "Ops Helper",
		Role:           "Monitor CI and releases.",
		Avatar:         "terminal",
		Accent:         "amber",
		AllowWebSearch: true,
		Channel:        &BotChannelBinding{Type: "telegram", TargetID: "12345", Enabled: false},
	})
	if err != nil || len(list) != 3 || list[2].ID != "ops-helper" {
		t.Fatalf("unexpected saved bots: err=%v list=%+v", err, list)
	}

	// Reject unknown channel type.
	if _, err := h.Bots(ctx, st.Revision, BotInput{
		Action:  "save",
		Name:    "Bad",
		Channel: &BotChannelBinding{Type: "carrier-pigeon"},
	}); err == nil {
		t.Fatal("expected unknown channel type to fail")
	}

	// Remove custom bot.
	list, err = h.Bots(ctx, st.Revision, BotInput{Action: "remove", ID: "ops-helper"})
	if err != nil || len(list) != 2 {
		t.Fatalf("unexpected bots after remove: err=%v list=%+v", err, list)
	}
}

func TestBotRoomMentionOrderPassAndMessageBotHandoff(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Role    string `json:"role"`
				Content any    `json:"content"`
			} `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		sys := ""
		if len(body.Messages) > 0 {
			sys, _ = body.Messages[0].Content.(string)
		}
		n := calls.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		switch {
		case strings.Contains(sys, "You are Reviewer") && n == 1:
			// Mentioned first -> Reviewer answers first.
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Reviewer checked: looks solid.\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
		case strings.Contains(sys, "You are Lead") && n == 2:
			// Lead has nothing new to add -> responds PASS.
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"PASS\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
		default:
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
		}
	}))
	defer srv.Close()

	tmp, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	profile := filepath.Join(tmp, "kipivo", "desktop")
	projDir := filepath.Join(tmp, "project")
	_ = os.MkdirAll(profile, 0o700)
	_ = os.MkdirAll(projDir, 0o700)

	modelID := "77777777-7777-4777-8777-777777777771"
	rawModels, _ := json.Marshal([]storedModel{{
		Profile: Profile{
			ID:            modelID,
			Name:          "Mock",
			API:           "openai-completions",
			BaseURL:       srv.URL + "/v1",
			Model:         "gpt-mock",
			ContextWindow: 32768,
		},
		Key: "sk-mock",
	}})
	_ = os.WriteFile(filepath.Join(profile, "providers.json"), rawModels, 0o600)

	h := New(Runtime{Profile: profile}, Dialogs{
		Pick: func(context.Context, bool, string) (string, error) { return projDir, nil },
	})
	defer h.Close()

	ctx := t.Context()
	st, err := h.Open(ctx)
	if err != nil {
		t.Fatal(err)
	}
	st, err = h.Account(ctx, st.Revision, "local", "en")
	if err != nil {
		t.Fatal(err)
	}
	st, err = h.Choose(ctx, st.Revision, "en")
	if err != nil {
		t.Fatal(err)
	}

	res, err := h.BotRoomTurn(ctx, st.Revision, BotRoomRequest{
		BotIDs:   []string{"lead", "reviewer"},
		Question: "@Reviewer please check this module",
		Locale:   "en",
	})
	if err != nil {
		t.Fatalf("BotRoomTurn failed: %v", err)
	}
	if len(res.Replies) != 2 {
		t.Fatalf("expected 2 room replies, got %d", len(res.Replies))
	}
	if res.Replies[0].BotID != "reviewer" || !strings.Contains(res.Replies[0].Answer, "looks solid") {
		t.Fatalf("expected @Reviewer to speak first, got %+v", res.Replies[0])
	}
	if res.Replies[1].BotID != "lead" || !res.Replies[1].Passed || res.Replies[1].Answer != "" {
		t.Fatalf("expected Lead to PASS silently, got %+v", res.Replies[1])
	}
}
