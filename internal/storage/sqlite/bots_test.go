package sqlite

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

type countingReader struct {
	querier
	reads int
}

func (r *countingReader) QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error) {
	r.reads++
	return r.querier.QueryContext(ctx, query, args...)
}

func (r *countingReader) QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row {
	r.reads++
	return r.querier.QueryRowContext(ctx, query, args...)
}

func TestBotViewsBatchPartnersAndCurrentGrants(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for i := range 50 {
		id := fmt.Sprintf("peer-%02d", i)
		if err := db.Bots().Create(ctx, storage.Bot{ID: id, Name: fmt.Sprintf("Bot %02d", 50-i)}); err != nil {
			t.Fatal(err)
		}
	}
	for _, peer := range []string{"peer-20", "peer-00"} {
		if err := db.Bots().SetPartnership(ctx, "peer-10", peer, true); err != nil {
			t.Fatal(err)
		}
	}
	past, future := time.Now().Add(-time.Hour), time.Now().Add(time.Hour)
	for i, grant := range []permissions.Grant{
		{Scope: permissions.ScopeBot, ScopeID: "peer-10", Capability: tools.CapWebSearch, ExpiresAt: &future},
		{Scope: permissions.ScopeBot, ScopeID: "peer-10", Capability: tools.CapFetchContent, ExpiresAt: &past},
		{Scope: permissions.ScopeBot, ScopeID: "peer-10", Capability: tools.CapFetchContent, RevokedAt: &past},
		{Scope: permissions.ScopeBot, ScopeID: "peer-10", Capability: tools.CapFetchContent, PolicyVersion: permissions.CurrentPolicyVersion + 1},
		{Scope: permissions.ScopeBot, ScopeID: "peer-20", Capability: tools.CapFetchContent},
		{Scope: permissions.ScopeRun, ScopeID: "peer-10", Capability: tools.CapFetchContent},
	} {
		grant.ID = fmt.Sprintf("test-%d", i)
		grant.BotID = "peer-10"
		grant.Trigger = storage.TriggerScheduled
		if err := db.GrantStore().Create(ctx, grant); err != nil {
			t.Fatal(err)
		}
	}

	counter := &countingReader{querier: db.db}
	repo := &botRepo{q: counter}
	all, err := repo.ListViews(ctx, "")
	if err != nil || len(all) != 51 || !all[0].IsDefault || counter.reads != 1 {
		t.Fatalf("directory: %d rows, %d queries, %v", len(all), counter.reads, err)
	}
	for _, row := range all {
		if row.PartnerIDs == nil || !row.WebSearch || !row.FetchContent || row.ScheduledWebSearch != (row.ID == "peer-10") || row.ScheduledFetchContent {
			t.Fatalf("incorrect partners or web grants on %s", row.ID)
		}
	}
	one, err := repo.ListViews(ctx, "peer-10")
	if err != nil || len(one) != 1 || !slices.Equal(one[0].PartnerIDs, []string{"peer-20", "peer-00"}) || !one[0].ScheduledWebSearch || one[0].ScheduledFetchContent {
		t.Fatalf("single view lost partner ordering or grant isolation: %v", err)
	}
}
