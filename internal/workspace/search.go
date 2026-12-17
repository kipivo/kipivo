package workspace

import (
	"context"
	"strings"
	"sync"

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

// Search owns one profile's provider selection and credential rotation.
// The executor receives a snapshot and a scoped resolver, never the vault.
type Search struct {
	writeMu  sync.Mutex
	store    *sqlite.Store
	creds    provider.CredentialStore
	endpoint string
}

func (s *Search) view(v sqlite.SearchSettings) SearchSettingsView {
	return SearchSettingsView{Primary: v.Primary, Fallback: v.Fallback, SearxURL: v.SearxURL, HasBraveKey: v.BraveRef != "", HasTavilyKey: v.TavilyRef != "", CustomDuckDuckGo: s.endpoint != ""}
}

func (s *Search) Load(ctx context.Context) (tools.SearchPlan, tools.SearchKeyFunc, error) {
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

func (s *Search) Settings(ctx context.Context) (SearchSettingsView, error) {
	v, err := s.store.SearchSettings(ctx)
	if err != nil {
		return SearchSettingsView{}, err
	}
	return s.view(v), nil
}

func (s *Search) Save(ctx context.Context, in SaveSearchSettingsInput) (view SearchSettingsView, err error) {
	plan, err := (tools.SearchPlan{Primary: in.Primary, Fallback: in.Fallback, SearxURL: in.SearxURL}).Normalize()
	if err != nil {
		return SearchSettingsView{}, err
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	v, err := s.store.SearchSettings(ctx)
	if err != nil {
		return SearchSettingsView{}, err
	}
	v.SearchPlan = plan
	// Publish both references atomically. A failed key write must not change
	// either provider's active key or the search destination.
	rotation := provider.NewCredentialRotation(s.creds)
	defer func() {
		if rotation.Rollback(ctx) != nil {
			err = apperr.New(apperr.CodeInvalidCredentials, "search.key_cleanup_failed")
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
		if slot.remove || slot.key != "" {
			*slot.ref, err = rotation.Replace(ctx, slot.engine, old, slot.key)
			if err != nil {
				return SearchSettingsView{}, apperr.New(apperr.CodeInvalidCredentials, "search.key_write_failed")
			}
		}
		if *slot.ref == "" && (plan.Primary == slot.engine || plan.Fallback == slot.engine) {
			return SearchSettingsView{}, apperr.New(apperr.CodeInvalidCredentials, "search.key_required")
		}
	}
	if err := s.store.SaveSearchSettings(ctx, v); err != nil {
		return SearchSettingsView{}, err
	}
	if err := rotation.Commit(ctx); err != nil {
		return SearchSettingsView{}, apperr.New(apperr.CodeInvalidCredentials, "search.key_cleanup_failed")
	}
	return s.view(v), nil
}

// Check tests only the saved primary source. Never accept arbitrary search
// terms or let a working fallback hide a broken primary.
func (s *Search) Check(ctx context.Context, primary string) (int, error) {
	plan, key, err := s.Load(ctx)
	if err != nil {
		return 0, err
	}
	if plan.Primary != primary {
		return 0, apperr.New(apperr.CodeRequestConflict, "search.settings_changed")
	}
	plan.Fallback = "none"
	exec := tools.NewConfiguredWebExecutor(s.endpoint, func(context.Context) (tools.SearchPlan, tools.SearchKeyFunc, error) {
		return plan, key, nil
	})
	call, spec, err := tools.NewDefaultRegistry(nil).ValidateProposal("web_search", []byte(`{"query":"RFC 9110","limit":5}`))
	if err != nil {
		return 0, err
	}
	result, err := exec.Execute(ctx, call, spec)
	if err != nil {
		return 0, err
	}
	if len(result.Sources) == 0 {
		return 0, apperr.New(apperr.CodeEvidenceUnavailable, "search.no_results")
	}
	return len(result.Sources), nil
}
