package sqlite

import (
	"database/sql"
	"errors"
	"testing"

	"kipivo.local/kipivo/internal/storage"
)

func TestModelOutputSettingsUpgrade(t *testing.T) {
	ctx, dir := t.Context(), t.TempDir()
	db, err := openWithOptions(ctx, dir, openOptions{migrations: defaultMigrations[:20]})
	if err != nil {
		t.Fatal(err)
	}
	rec := storage.ProviderRecord{ID: "p", DisplayName: "test", Endpoint: "https://example.invalid", CredentialRef: "test"}
	if err := db.Providers().Upsert(ctx, rec); err != nil {
		t.Fatal(err)
	}
	manual := storage.ModelSettings{ProviderID: "p", ModelID: "manual", ContextWindow: 32768, MaxOutputTokens: 4096, ToolCalls: true, TokenCounter: "estimate"}
	if err := db.Providers().SaveModelSettings(ctx, manual); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	repo := db.Providers()
	auto := manual
	auto.ModelID, auto.MaxOutputTokens = "auto", 0
	if err := repo.SaveModelSettings(ctx, auto); err != nil {
		t.Fatal(err)
	}
	for _, want := range []storage.ModelSettings{manual, auto} {
		if got, err := repo.ModelSettings(ctx, "p", want.ModelID); err != nil || got != want {
			t.Fatal("settings changed", want.ModelID, err)
		}
	}
	for _, invalid := range []int{-1, auto.ContextWindow} {
		auto.MaxOutputTokens = invalid
		if err := repo.SaveModelSettings(ctx, auto); err == nil {
			t.Fatalf("saved invalid output %d", invalid)
		}
	}
	rec.Endpoint += "/v2"
	if err := repo.Upsert(ctx, rec); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"manual", "auto"} {
		if _, err := repo.ModelSettings(ctx, "p", id); !errors.Is(err, sql.ErrNoRows) {
			t.Fatal("stale settings after endpoint change", id, err)
		}
	}
}

func TestModelCatalogPersistsAndInvalidatesWithCredential(t *testing.T) {
	ctx, dir := t.Context(), t.TempDir()
	db, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	repo := db.Providers()
	rec := storage.ProviderRecord{ID: "catalog", DisplayName: "Catalog", Endpoint: "https://example.invalid", CredentialRef: "key-a"}
	if err := repo.Upsert(ctx, rec); err != nil {
		t.Fatal(err)
	}
	entry := storage.ModelCatalogEntry{ProviderID: rec.ID, ModelID: "model-a", DisplayName: "Model A", ContextWindow: 65536, MaxOutputTokens: 4096, ToolCalls: true, Streaming: true, Source: "remote"}
	if err := repo.ReplaceModelCatalog(ctx, rec.ID, rec.CredentialRef, []storage.ModelCatalogEntry{entry}); err != nil {
		t.Fatal(err)
	}
	got, err := repo.ListModelCatalog(ctx, rec.ID)
	if err != nil || len(got) != 1 || got[0].ModelID != entry.ModelID || !got[0].ToolCalls {
		t.Fatalf("catalog not persisted: %+v, %v", got, err)
	}
	if err := repo.ReplaceModelCatalog(ctx, rec.ID, "old-key", nil); err == nil {
		t.Fatal("stale credential replaced catalog")
	}
	rec.CredentialRef = "key-b"
	if err := repo.Upsert(ctx, rec); err != nil {
		t.Fatal(err)
	}
	if got, err := repo.ListModelCatalog(ctx, rec.ID); err != nil || len(got) != 0 {
		t.Fatalf("catalog survived credential rotation: %+v, %v", got, err)
	}
}
