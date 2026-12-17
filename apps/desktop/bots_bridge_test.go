package main

import (
	"context"
	"path/filepath"
	"testing"

	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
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
		store: store,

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

	// Disable reading on the default Bot only.
	defaultUpdated, err := bridge.SetBotWebPermission(SetBotScopedWebPermissionInput{
		BotID:      defaultBot.ID,
		Capability: "fetch_content",
		Enabled:    false,
	})
	if err != nil || !defaultUpdated.WebSearch || defaultUpdated.FetchContent {
		t.Fatalf("expected default bot web_search=true, fetch_content=false; got %+v err=%v", defaultUpdated, err)
	}

	for _, id := range []string{"", "   ", "bot_missing"} {
		if _, err := bridge.SaveBot(SaveBotInput{ID: &id, Name: "Missing"}); err == nil {
			t.Fatal("unknown bot update succeeded")
		}
	}
	if list, err := bridge.ListBots(); err != nil || len(list) != 1 {
		t.Fatal("a failed update created a new bot")
	}

	// Create a named Bot; its default permissions are independent.
	researchBot, err := bridge.SaveBot(SaveBotInput{
		Name:            "Researcher",
		Instructions:    "Cite sources concisely.",
		DefaultModelRef: "fixture/fixture-text",
	})
	if err != nil {
		t.Fatalf("create bot: %v", err)
	}
	if researchBot.IsDefault || researchBot.Revision != 1 || !researchBot.WebSearch || !researchBot.FetchContent || researchBot.ScheduledWebSearch || researchBot.ScheduledFetchContent {
		t.Fatalf("unexpected new named bot state: %+v", researchBot)
	}

	// Update named Bot -> revision must increment to 2.
	edited, err := bridge.SaveBot(SaveBotInput{
		ID:              &researchBot.ID,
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

func TestBotPartnershipsStayInProfile(t *testing.T) {
	a := testHost(t)
	activate := func(id string) *Bots {
		t.Helper()
		if err := a.activate(a.windowContext(), preferenceOwner("https://test.invalid", id)); err != nil {
			t.Fatal(err)
		}
		return &a.host.bots
	}
	b := activate("one")
	if _, err := b.SaveBot(SaveBotInput{Name: "invalid", Specialty: "multi\nline"}); err == nil {
		t.Fatal("invalid specialty accepted")
	}
	peer, err := b.SaveBot(SaveBotInput{Name: "Peer", Specialty: " research "})
	if err != nil || peer.Specialty != "research" || len(peer.PartnerIDs) != 0 {
		t.Fatal("unexpected new bot", err)
	}
	for _, id := range []string{"", "missing", peer.ID} {
		if _, err := b.SetPartnership(peer.ID, id, true); err == nil {
			t.Fatal("invalid partner accepted")
		}
	}
	check := func(list []storage.BotView, err error) {
		t.Helper()
		if err != nil || len(list) != 2 {
			t.Fatal("missing pair", err)
		}
		for i, item := range list {
			if len(item.PartnerIDs) != 1 || item.PartnerIDs[0] != list[1-i].ID {
				t.Fatal("not reciprocal")
			}
		}
	}
	check(b.SetPartnership(sqlite.DefaultBotID, peer.ID, true))
	check(b.SetPartnership(peer.ID, sqlite.DefaultBotID, true))
	a.deactivate()
	if list, err := activate("two").ListBots(); err != nil || len(list) != 1 || len(list[0].PartnerIDs) != 0 {
		t.Fatal("cross-profile exposure", err)
	}
	a.deactivate()
	b = activate("one")
	check(b.ListBots())
	updated, err := b.SaveBot(SaveBotInput{ID: &peer.ID, Name: "Peer", Specialty: "review"})
	if err != nil || updated.Specialty != "review" || len(updated.PartnerIDs) != 1 {
		t.Fatal("lost partner on update", err)
	}
	list, err := b.SetPartnership(peer.ID, sqlite.DefaultBotID, false)
	if err != nil || len(list) != 2 || len(list[0].PartnerIDs)+len(list[1].PartnerIDs) != 0 {
		t.Fatal("removal failed", err)
	}
}

func TestBotsBridgeIndependentWebTogglesPersistAcrossReopen(t *testing.T) {
	ctx := context.Background()
	dbDir := filepath.Join(t.TempDir(), "perm-bridge")

	openBridge := func() (*sqlite.Store, *Bots) {
		store, err := sqlite.Open(ctx, dbDir)
		if err != nil {
			t.Fatalf("open sqlite: %v", err)
		}
		grants := store.GrantStore()
		return store, &Bots{
			store: store,

			evaluator: permissions.NewEvaluator(grants),
		}
	}

	store1, bridge1 := openBridge()
	bots, err := bridge1.ListBots()
	if err != nil || len(bots) != 1 || !bots[0].IsDefault {
		t.Fatalf("initial get: %v", err)
	}
	initial := bots[0]
	if !initial.WebSearch || !initial.FetchContent {
		t.Fatalf("expected both permissions on initially, got %+v", initial)
	}

	// Revoke page reads without changing search.
	afterSearch, err := bridge1.SetBotWebPermission(SetBotScopedWebPermissionInput{BotID: initial.ID,
		Capability: "fetch_content",
		Enabled:    false,
	})
	if err != nil {
		t.Fatalf("revoke fetch_content: %v", err)
	}
	if !afterSearch.WebSearch || afterSearch.FetchContent {
		t.Fatalf("expected web_search=true, fetch_content=false, got %+v", afterSearch)
	}

	// Reject unknown capability.
	if _, err := bridge1.SetBotWebPermission(SetBotScopedWebPermissionInput{BotID: initial.ID,
		Capability: "shell_exec",
		Enabled:    true,
	}); err == nil {
		t.Fatalf("expected error on unsupported capability")
	}

	scheduled, err := bridge1.SetBotScheduledWebPermission(SetBotScopedWebPermissionInput{BotID: initial.ID, Capability: "fetch_content", Enabled: true})
	if err != nil || scheduled.FetchContent || !scheduled.ScheduledFetchContent {
		t.Fatal("scheduled grant leaked into interactive permissions", err)
	}
	if err := store1.Close(); err != nil {
		t.Fatal(err)
	}

	// Reopen and verify persistence, then revoke.
	store2, bridge2 := openBridge()
	defer func() { _ = store2.Close() }()

	bots, err = bridge2.ListBots()
	if err != nil || len(bots) != 1 || bots[0].ID != initial.ID {
		t.Fatalf("reloaded get: %v", err)
	}
	reloaded := bots[0]
	if !reloaded.WebSearch || reloaded.FetchContent {
		t.Fatalf("expected persisted web_search=true, fetch_content=false, got %+v", reloaded)
	}

	revoked, err := bridge2.SetBotWebPermission(SetBotScopedWebPermissionInput{BotID: initial.ID,
		Capability: "web_search",
		Enabled:    false,
	})
	if err != nil {
		t.Fatalf("revoke web_search: %v", err)
	}
	if revoked.WebSearch || revoked.FetchContent || !revoked.ScheduledFetchContent {
		t.Fatalf("expected both false after revoke, got %+v", revoked)
	}
}
