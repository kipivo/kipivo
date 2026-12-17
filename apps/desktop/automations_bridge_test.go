package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"

	"kipivo.local/kipivo/internal/skills"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

func TestInspectSkillResolvesOnlyTheReviewedSource(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	store, err := sqlite.Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	a := &Automations{store: store}
	dir := filepath.Join(home, ".pi", "agent", "prompts")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "review-fixture.md")
	if err := os.WriteFile(path, []byte("Review $@"), 0600); err != nil {
		t.Fatal(err)
	}
	entries, err := a.DiscoverPiResources()
	if err != nil || len(entries) != 1 {
		t.Fatalf("discovery returned %d entries: %v", len(entries), err)
	}
	source := InspectSkillInput{ResourceID: entries[0].ID}
	review, err := a.InspectSkill(source)
	if err != nil || review.Package == nil || review.Info.Name != "review-fixture" || review.Info.Version != entries[0].Info.Version {
		t.Fatalf("inspection did not return the discovered version: %v", err)
	}
	inline, err := a.InspectSkill(InspectSkillInput{Package: review.Package})
	if err != nil || inline.Info.Version != review.Info.Version || inline.Package != nil {
		t.Fatalf("inline inspection changed the version or echoed the files: %v", err)
	}
	ref := &PackageVersion{Name: review.Info.Name, Version: review.Info.Version}
	if _, err := a.InspectSkill(InspectSkillInput{Installed: ref}); err == nil {
		t.Fatal("inspection installed the skill")
	}
	if err := os.WriteFile(path, []byte("Changed $@"), 0600); err != nil {
		t.Fatal(err)
	}
	bot, err := store.Bots().EnsureDefault(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.Invoke(bot.ID, CatalogCommand{InstallSkill: &SkillInstall{Package: *review.Package, Reviewed: review.Info.Version}}); err != nil {
		t.Fatal(err)
	}
	saved, err := a.InspectSkill(InspectSkillInput{Installed: ref})
	if err != nil || saved.Package == nil || !slices.Equal(saved.Package.Files, review.Package.Files) {
		t.Fatalf("installed version changed after preview: %v", err)
	}
	for i, bad := range []InspectSkillInput{
		{}, {Package: &skills.Package{}}, source, {ResourceID: path},
		{Installed: &PackageVersion{Name: ref.Name, Version: "stale"}},
		{Package: review.Package, Installed: ref},
		{Package: review.Package, ResourceID: source.ResourceID},
		{Installed: ref, ResourceID: source.ResourceID},
	} {
		if _, err := a.InspectSkill(bad); err == nil {
			t.Errorf("accepted invalid source %d", i)
		}
	}
}
