package main

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

func TestSearchSettingsProfileAndKeyRotation(t *testing.T) {
	t.Setenv("KIPIVO_SEARCH_ENDPOINT", "")
	a := testHost(t)
	ctx := t.Context()
	first := preferenceOwner("https://one.invalid", "test")
	if err := a.activate(a.windowContext(), first); err != nil {
		t.Fatal(err)
	}
	p := &a.host.providers
	v, err := p.GetSearchSettings()
	if err != nil || v.Primary != tools.DuckDuckGo || v.Fallback != "auto" || v.HasBraveKey || v.HasTavilyKey {
		t.Fatal("defaults", err)
	}
	input := SaveSearchSettingsInput{Primary: tools.Brave, Fallback: tools.Tavily}
	if _, err := p.SaveSearchSettings(input); err == nil {
		t.Fatal("accepted missing keys")
	}
	input.BraveKey = "temporary-one"
	input.TavilyKey = "temporary-two"
	v, err = p.SaveSearchSettings(input)
	if err != nil || !v.HasBraveKey || !v.HasTavilyKey {
		t.Fatal("save", err)
	}
	refs, err := a.host.runtime.Store.SearchSettings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal([]any{v, refs})
	if strings.Contains(string(raw), "temporary") {
		t.Fatal("secret in view or SQLite settings")
	}
	a.deactivate()
	if _, err = p.GetSearchSettings(); err == nil {
		t.Fatal("read settings while locked")
	}
	if err := a.activate(a.windowContext(), preferenceOwner("https://one.invalid", "other")); err != nil {
		t.Fatal(err)
	}
	if current, err := p.GetSearchSettings(); err != nil || current.Primary != tools.DuckDuckGo || current.HasBraveKey || current.HasTavilyKey {
		t.Fatal("leaked profile", err)
	}
	if ok, _ := a.host.credentials(storage.DesktopIdentifier+".search."+a.host.owner).Has(ctx, refs.BraveRef); ok {
		t.Fatal("leaked profile credential")
	}
	if err := a.activate(a.windowContext(), first); err != nil {
		t.Fatal(err)
	}
	plan, read, err := p.search.Load(ctx)
	if err != nil || plan.Primary != tools.Brave || plan.Fallback != tools.Tavily {
		t.Fatal("lost saved preferences")
	}
	if k, err := read(ctx, tools.Tavily); err != nil || k != input.TavilyKey {
		t.Fatal("wrong credential")
	}
	v, err = p.SaveSearchSettings(SaveSearchSettingsInput{Primary: tools.SearxNG, Fallback: tools.Brave, SearxURL: "https://search.example.org/", BraveKey: "rotated", RemoveTavilyKey: true})
	if err != nil || v.HasTavilyKey || !v.HasBraveKey || v.SearxURL != "https://search.example.org/search" {
		t.Fatal("rotation", err)
	}
	for _, ref := range []string{refs.BraveRef, refs.TavilyRef} {
		if has, _ := a.host.credentials(storage.DesktopIdentifier+".search."+a.host.owner).Has(ctx, ref); has {
			t.Fatal("retired key retained")
		}
	}
	if _, err := p.SaveSearchSettings(SaveSearchSettingsInput{Primary: tools.Brave, Fallback: "none"}); err != nil {
		t.Fatal(err)
	}
	_, read, err = p.search.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if k, err := read(ctx, tools.Brave); err != nil || k != "rotated" {
		t.Fatal("blank form cleared key")
	}
}

type failingSearchStore struct {
	provider.CredentialStore
	added string
}

func (s *failingSearchStore) Put(ctx context.Context, ref, secret string) error {
	if strings.HasPrefix(ref, tools.Tavily+"/") {
		return errors.New("simulated locked credential store")
	}
	s.added = ref
	return s.CredentialStore.Put(ctx, ref, secret)
}

func TestSearchSettingsRollback(t *testing.T) {
	a := testHost(t)
	creds := &failingSearchStore{CredentialStore: provider.NewMemoryCredentialStore()}
	factory := a.host.credentials
	a.host.credentials = func(service string) provider.CredentialStore {
		if strings.HasPrefix(service, storage.DesktopIdentifier+".search.") {
			return creds
		}
		return factory(service)
	}
	if err := a.activate(a.windowContext(), preferenceOwner("https://test.invalid", "rollback")); err != nil {
		t.Fatal(err)
	}
	p := &a.host.providers
	if _, err := p.SaveSearchSettings(SaveSearchSettingsInput{Primary: tools.Brave, Fallback: tools.Tavily, BraveKey: "first", TavilyKey: "second"}); err == nil {
		t.Fatal("expected write failure")
	}
	if v, err := p.GetSearchSettings(); err != nil || v.HasBraveKey || v.Primary != tools.DuckDuckGo {
		t.Fatal("partially committed settings", err)
	}
	if ok, _ := creds.Has(t.Context(), creds.added); ok || creds.added == "" {
		t.Fatal("partial write was not rolled back")
	}
}
