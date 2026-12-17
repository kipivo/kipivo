package main

import (
	"context"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/workspace"
)

type SearchSettingsView = workspace.SearchSettingsView
type SaveSearchSettingsInput = workspace.SaveSearchSettingsInput

func (p *Providers) GetSearchSettings() (SearchSettingsView, error) {
	if p.search == nil {
		return SearchSettingsView{}, apperr.New(apperr.CodeStorageUnavailable, "search.settings_unavailable")
	}
	return p.search.Settings(context.Background())
}

func (p *Providers) SaveSearchSettings(in SaveSearchSettingsInput) (SearchSettingsView, error) {
	if p.search == nil {
		return SearchSettingsView{}, apperr.New(apperr.CodeStorageUnavailable, "search.settings_unavailable")
	}
	return p.search.Save(context.Background(), in)
}

// CheckSearchSource runs a fixed public query against the saved primary only.
func (p *Providers) CheckSearchSource(ctx context.Context, primary string) (int, error) {
	if p.search == nil {
		return 0, apperr.New(apperr.CodeStorageUnavailable, "search.settings_unavailable")
	}
	return p.search.Check(ctx, primary)
}
