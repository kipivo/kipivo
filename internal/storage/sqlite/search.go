package sqlite

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"

	"kipivo.local/kipivo/internal/tools"
)

// Only opaque references belong in the profile DB.
type SearchSettings struct {
	tools.SearchPlan
	BraveRef, TavilyRef string
}

func (s *Store) SearchSettings(ctx context.Context) (SearchSettings, error) {
	return (&providerRepo{q: s.db}).searchSettings(ctx)
}

func (r *providerRepo) SearchVersion(ctx context.Context) (string, error) {
	p, err := r.searchSettings(ctx)
	if err != nil {
		return "", err
	}
	data, err := json.Marshal(p)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:]), nil
}

func (r *providerRepo) searchSettings(ctx context.Context) (SearchSettings, error) {
	var p SearchSettings
	err := r.q.QueryRowContext(ctx, "SELECT primary_engine,fallback_engine,searx_url,brave_ref,tavily_ref FROM search_settings WHERE id=1").Scan(&p.Primary, &p.Fallback, &p.SearxURL, &p.BraveRef, &p.TavilyRef)
	if errors.Is(err, sql.ErrNoRows) {
		return SearchSettings{SearchPlan: tools.DefaultSearchPlan()}, nil
	}
	if err != nil {
		return SearchSettings{}, wrapStorageErr("search.settings_unavailable", err)
	}
	return p, nil
}

func (s *Store) SaveSearchSettings(ctx context.Context, p SearchSettings) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO search_settings(id,primary_engine,fallback_engine,searx_url,brave_ref,tavily_ref) VALUES(1,?,?,?,?,?)
 ON CONFLICT(id) DO UPDATE SET primary_engine=excluded.primary_engine,fallback_engine=excluded.fallback_engine,
 searx_url=excluded.searx_url,brave_ref=excluded.brave_ref,tavily_ref=excluded.tavily_ref`, p.Primary, p.Fallback, p.SearxURL, p.BraveRef, p.TavilyRef)
	if err != nil {
		return wrapStorageErr("search.settings_unavailable", err)
	}
	return nil
}
