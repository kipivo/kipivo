package main

import (
	"context"
	"strings"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage/sqlite"
	"kipivo.local/kipivo/internal/tools"
)

type SearchSettingsView struct {
	Primary          string `json:"primary"`
	Fallback         string `json:"fallback"`
	SearxURL         string `json:"searxUrl"`
	HasBraveKey      bool   `json:"hasBraveKey"`
	HasTavilyKey     bool   `json:"hasTavilyKey"`
	CustomDuckDuckGo bool   `json:"customDuckDuckGo"`
}

type SaveSearchSettingsInput struct {
	Primary         string `json:"primary"`
	Fallback        string `json:"fallback"`
	SearxURL        string `json:"searxUrl"`
	BraveKey        string `json:"braveKey"`
	TavilyKey       string `json:"tavilyKey"`
	RemoveBraveKey  bool   `json:"removeBraveKey"`
	RemoveTavilyKey bool   `json:"removeTavilyKey"`
}

type webSearch struct {
	store          *sqlite.Store
	creds          provider.CredentialStore
	customEndpoint bool
}

func (s *webSearch) view(v sqlite.SearchSettings) SearchSettingsView {
	return SearchSettingsView{Primary: v.Primary, Fallback: v.Fallback, SearxURL: v.SearxURL, HasBraveKey: v.BraveRef != "", HasTavilyKey: v.TavilyRef != "", CustomDuckDuckGo: s.customEndpoint}
}

func (s *webSearch) load(ctx context.Context) (tools.SearchPlan, tools.SearchKeyFunc, error) {
	v, err := s.store.SearchSettings(ctx)
	if err != nil {
		return tools.SearchPlan{}, nil, err
	}
	return v.SearchPlan, func(ctx context.Context, engine string) (string, error) {
		ref := v.BraveRef
		if engine == tools.Tavily {
			ref = v.TavilyRef
		}
		if !strings.HasPrefix(ref, engine+"/") {
			return "", apperr.New(apperr.CodeInvalidCredentials, "search.key_unavailable")
		}
		return s.creds.Get(ctx, ref)
	}, nil
}

func (p *Providers) GetSearchSettings() (SearchSettingsView, error) {
	if p.search == nil {
		return SearchSettingsView{}, apperr.New(apperr.CodeStorageUnavailable, "search.settings_unavailable")
	}
	v, err := p.search.store.SearchSettings(context.Background())
	if err != nil {
		return SearchSettingsView{}, err
	}
	return p.search.view(v), nil
}

func (p *Providers) SaveSearchSettings(in SaveSearchSettingsInput) (SearchSettingsView, error) {
	s := p.search
	if s == nil {
		return SearchSettingsView{}, apperr.New(apperr.CodeStorageUnavailable, "search.settings_unavailable")
	}
	plan, err := (tools.SearchPlan{Primary: in.Primary, Fallback: in.Fallback, SearxURL: in.SearxURL}).Normalize()
	if err != nil {
		return SearchSettingsView{}, err
	}
	p.writeMu.Lock()
	defer p.writeMu.Unlock()
	ctx := context.Background()
	v, err := s.store.SearchSettings(ctx)
	if err != nil {
		return SearchSettingsView{}, err
	}
	v.SearchPlan = plan
	// Publish both references atomically. A failed key write must not change
	// either provider's active key or the search destination.
	var added, retired []string
	committed := false
	defer func() {
		if !committed {
			for _, ref := range added {
				_ = s.creds.Delete(ctx, ref)
			}
		}
	}()
	for _, slot := range []struct {
		engine, key string
		remove      bool
		ref         *string
	}{
		{tools.Brave, strings.TrimSpace(in.BraveKey), in.RemoveBraveKey, &v.BraveRef},
		{tools.Tavily, strings.TrimSpace(in.TavilyKey), in.RemoveTavilyKey, &v.TavilyRef},
	} {
		old := *slot.ref
		if len(slot.key) > 4096 || strings.ContainsAny(slot.key, "\r\n\x00") || (slot.remove && slot.key != "") || old != "" && !strings.HasPrefix(old, slot.engine+"/") {
			return SearchSettingsView{}, apperr.New(apperr.CodeInvalidCredentials, "search.invalid_key")
		}
		if slot.remove {
			*slot.ref = ""
		} else if slot.key != "" {
			ref := slot.engine + "/" + uuid.NewString()
			if err := s.creds.Put(ctx, ref, slot.key); err != nil {
				return SearchSettingsView{}, apperr.New(apperr.CodeInvalidCredentials, "search.key_write_failed")
			}
			added = append(added, ref)
			*slot.ref = ref
		}
		if *slot.ref == "" && (plan.Primary == slot.engine || plan.Fallback == slot.engine) {
			return SearchSettingsView{}, apperr.New(apperr.CodeInvalidCredentials, "search.key_required")
		}
		if old != "" && *slot.ref != old {
			retired = append(retired, old)
		}
	}
	if err := s.store.SaveSearchSettings(ctx, v); err != nil {
		return SearchSettingsView{}, err
	}
	committed = true
	var cleanupFailed bool
	for _, ref := range retired {
		if err := s.creds.Delete(ctx, ref); err != nil {
			cleanupFailed = true
		}
	}
	if cleanupFailed {
		return SearchSettingsView{}, apperr.New(apperr.CodeInvalidCredentials, "search.key_cleanup_failed")
	}
	return s.view(v), nil
}
