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
