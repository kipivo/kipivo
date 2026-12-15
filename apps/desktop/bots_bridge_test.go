package main

import (
	"context"
	"path/filepath"
	"testing"

	"kipivo.local/desktop/internal/chat"
	"kipivo.local/desktop/internal/permissions"
	"kipivo.local/desktop/internal/storage/sqlite"
)

func TestBotsBridgeCRUDRevisionsDeleteGuardsAndIsolatedGrants(t *testing.T) {
	ctx := context.Background()
	store, err := sqlite.Open(ctx, filepath.Join(t.TempDir(), "bots-bridge"))
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer func() { _ = store.Close() }()

	grants := store.GrantStore()
	eval := permissions.NewEvaluator(grants)
	bridge := &Bots{
		store:     store,
		grants:    grants,
		evaluator: eval,
	}

	initial, err := bridge.ListBots()
	if err != nil {
		t.Fatalf("list bots: %v", err)
	}
	if len(initial) != 1 || !initial[0].IsDefault {
		t.Fatalf("expected 1 default bot, got %+v", initial)
	}
	defaultBot := initial[0]

	// Grant web_search to the default Bot only.
	defaultUpdated, err := bridge.SetBotWebPermission(SetBotScopedWebPermissionInput{
		BotID:      defaultBot.ID,
		Capability: "web_search",
		Enabled:    true,
	})
	if err != nil || !defaultUpdated.WebSearch || defaultUpdated.FetchContent {
		t.Fatalf("expected default bot web_search=true, fetch_content=false; got %+v err=%v", defaultUpdated, err)
	}

	// Create a named Bot; it must NOT inherit the default Bot's web_search grant.
	researchBot, err := bridge.CreateBot(CreateBotInput{
		Name:            "Researcher",
		Instructions:    "Cite sources concisely.",
		DefaultModelRef: "fixture/fixture-text",
	})
	if err != nil {
		t.Fatalf("create bot: %v", err)
	}
	if researchBot.IsDefault || researchBot.Revision != 1 || researchBot.WebSearch || researchBot.FetchContent {
		t.Fatalf("unexpected new named bot state: %+v", researchBot)
	}

	// Update named Bot -> revision must increment to 2.
	edited, err := bridge.UpdateBot(UpdateBotInput{
		ID:              researchBot.ID,
		Name:            "Deep Researcher",
		Instructions:    "Always verify dates.",
		DefaultModelRef: "openai/gpt-4o-mini",
	})
	if err != nil {
		t.Fatalf("update bot: %v", err)
	}
	if edited.Revision != 2 || edited.Name != "Deep Researcher" || edited.Instructions != "Always verify dates." {
		t.Fatalf("expected revision=2 and updated fields, got %+v", edited)
	}

	// Cannot delete default Bot.
	if err := bridge.DeleteBot(defaultBot.ID); err == nil {
		t.Fatalf("expected error deleting default bot")
	}

	// Create a conversation under the named Bot -> cannot delete while conversations exist.
	svc := chat.NewService(store)
	conv, err := svc.CreateConversation(ctx, chat.CreateInput{
		BotID: researchBot.ID,
		Title: "Named Bot Thread",
	})
	if err != nil {
		t.Fatalf("create conversation under named bot: %v", err)
	}
	if err := bridge.DeleteBot(researchBot.ID); err == nil {
		t.Fatalf("expected error deleting bot with existing conversations")
	}

	// After deleting the conversation, deleting the named Bot succeeds.
	if err := svc.DeleteConversation(ctx, conv.ID); err != nil {
		t.Fatalf("delete conversation: %v", err)
	}
	if err := bridge.DeleteBot(researchBot.ID); err != nil {
		t.Fatalf("delete unused named bot: %v", err)
	}
}
