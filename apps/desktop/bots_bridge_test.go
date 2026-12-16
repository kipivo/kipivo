package main

import (
	"context"
	"path/filepath"
	"testing"

	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/permissions"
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

	// Disable reading on the default Bot only.
	defaultUpdated, err := bridge.SetBotWebPermission(SetBotScopedWebPermissionInput{
		BotID:      defaultBot.ID,
		Capability: "fetch_content",
		Enabled:    false,
	})
	if err != nil || !defaultUpdated.WebSearch || defaultUpdated.FetchContent {
		t.Fatalf("expected default bot web_search=true, fetch_content=false; got %+v err=%v", defaultUpdated, err)
	}

	// Create a named Bot; its default permissions are independent.
	researchBot, err := bridge.CreateBot(CreateBotInput{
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
	if _, err := b.CreateBot(CreateBotInput{Name: "invalid", Specialty: "multi\nline"}); err == nil {
		t.Fatal("invalid specialty accepted")
	}
	peer, err := b.CreateBot(CreateBotInput{Name: "Peer", Specialty: " research "})
	if err != nil || peer.Specialty != "research" || len(peer.PartnerIDs) != 0 {
		t.Fatal("unexpected new bot", err)
	}
	for _, id := range []string{"", "missing", peer.ID} {
		if _, err := b.SetPartnership(peer.ID, id, true); err == nil {
			t.Fatal("invalid partner accepted")
		}
	}
	check := func(list []BotView, err error) {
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
	updated, err := b.UpdateBot(UpdateBotInput{ID: peer.ID, Name: "Peer", Specialty: "review"})
	if err != nil || updated.Specialty != "review" || len(updated.PartnerIDs) != 1 {
		t.Fatal("lost partner on update", err)
	}
	list, err := b.SetPartnership(peer.ID, sqlite.DefaultBotID, false)
	if err != nil || len(list) != 2 || len(list[0].PartnerIDs)+len(list[1].PartnerIDs) != 0 {
		t.Fatal("removal failed", err)
	}
}
