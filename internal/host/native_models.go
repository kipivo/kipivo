package host

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"kipivo/internal/ai"
)

// providers.json is managed natively in Go with atomic 0600 writes and a
// lockfile. Only Profile (without apiKey) crosses the client boundary.
type storedModel struct {
	Profile
	Key string `json:"apiKey"`
}

var modelID = regexp.MustCompile(`^[a-f0-9-]{36}$`)
var modelName = regexp.MustCompile(`^[\w./:@+-]{1,188}$`)

func (p storedModel) valid() bool {
	if !modelID.MatchString(p.ID) || strings.TrimSpace(p.Name) == "" || utf8.RuneCountInString(p.Name) > 64 ||
		!modelName.MatchString(p.Model) || p.ContextWindow < 8192 || p.ContextWindow > 2_000_000 ||
		len(p.FallbackIDs) > 3 || len(p.Key) > 4096 || utf8.RuneCountInString(p.BaseURL) > 512 {
		return false
	}
	switch p.API {
	case "openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai":
	default:
		return false
	}
	switch p.ReasoningEffort {
	case "off", "low", "medium", "high":
	default:
		return false
	}
	for _, c := range p.Key {
		if c < 0x21 || c > 0x7e {
			return false
		}
	}
	u, err := url.Parse(p.BaseURL)
	if err != nil || u.Hostname() == "" || u.User != nil || strings.ContainsAny(p.BaseURL, "?#\\") || u.Opaque != "" {
		return false
	}
	local := u.Hostname() == "127.0.0.1" || u.Hostname() == "::1" || strings.EqualFold(u.Hostname(), "localhost")
	return (local || p.Key != "") && (u.Scheme == "https" || local && u.Scheme == "http")
}

func (r Runtime) storedModels() ([]storedModel, error) {
	if ensureProfile(r.Profile) != nil {
		return nil, errConfig
	}
	raw, err := loadPrivate(filepath.Join(r.Profile, "providers.json"), 512<<10)
	if err != nil {
		return nil, errConfig
	}
	if raw == nil {
		return []storedModel{}, nil
	}
	var models []storedModel
	if json.Unmarshal(raw, &models) != nil || models == nil || len(models) > 32 {
		return nil, errConfig
	}
	seenIDs := make(map[string]bool, len(models))
	for i := range models {
		p := &models[i]
		if p.API == "" {
			p.API = "openai-completions"
		}
		if p.ReasoningEffort == "" {
			p.ReasoningEffort = "off"
		}
		p.HasKey = p.Key != ""
		p.DirectWebSearch = false // Derived for the desktop only, never trusted from disk.
		if seenIDs[p.ID] || !p.valid() {
			return nil, errConfig
		}
		seenIDs[p.ID] = true
	}
	for _, p := range models {
		seen := map[string]bool{p.ID: true}
		for _, id := range p.FallbackIDs {
			if !seenIDs[id] || seen[id] {
				return nil, errConfig
			}
			seen[id] = true
		}
	}
	return models, nil
}

func (r Runtime) publicModels() ([]Profile, error) {
	models, err := r.storedModels()
	if err != nil {
		return nil, err
	}
	return publicProfiles(models), nil
}

func publicProfiles(models []storedModel) []Profile {
	result := make([]Profile, len(models))
	for i, model := range models {
		result[i] = model.Profile
		result[i].DirectWebSearch = !model.DisableWebSearch && supportsDirectSearch(model.coreProvider())
	}
	return result
}

func (r Runtime) modelByID(id string) (storedModel, error) {
	models, err := r.storedModels()
	if err != nil {
		return storedModel{}, err
	}
	for _, p := range models {
		if p.ID == id {
			return p, nil
		}
	}
	return storedModel{}, errConfig
}

func randomUUIDv4() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16]), nil
}

func rewriteFallbackReferences(models []storedModel, oldID, replacementID string) []storedModel {
	out := make([]storedModel, len(models))
	for i, entry := range models {
		if !slices.Contains(entry.FallbackIDs, oldID) {
			out[i] = entry
			continue
		}
		var updated []string
		for _, id := range entry.FallbackIDs {
			if id != oldID {
				updated = append(updated, id)
				continue
			}
			if replacementID != "" && replacementID != entry.ID && !slices.Contains(entry.FallbackIDs, replacementID) {
				updated = append(updated, replacementID)
			}
		}
		entry.FallbackIDs = updated
		out[i] = entry
	}
	return out
}

func lockProvidersFile(profile string) (func(), error) {
	lockPath := filepath.Join(profile, ".providers.lock")
	deadline := time.Now().Add(5 * time.Second)
	wait := 10 * time.Millisecond
	for {
		f, err := os.OpenFile(lockPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err == nil {
			_ = f.Close()
			return func() { _ = os.Remove(lockPath) }, nil
		}
		if !os.IsExist(err) {
			return nil, errConfig
		}
		if info, statErr := os.Lstat(lockPath); statErr == nil {
			if !info.Mode().IsRegular() {
				return nil, errConfig
			}
			if time.Since(info.ModTime()) > 10*time.Second {
				_ = os.Remove(lockPath)
				continue
			}
		}
		if time.Now().After(deadline) {
			return nil, errConfig
		}
		time.Sleep(wait)
		if wait < 80*time.Millisecond {
			wait *= 2
		}
	}
}

func writeProvidersAtomically(profile string, models []storedModel) error {
	data, err := json.Marshal(models)
	if err != nil {
		return errConfig
	}
	id, err := randomUUIDv4()
	if err != nil {
		return errConfig
	}
	tmp := filepath.Join(profile, ".providers-"+id)
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return errConfig
	}
	_, writeErr := f.Write(data)
	closeErr := f.Close()
	if writeErr != nil || closeErr != nil {
		_ = os.Remove(tmp)
		return errConfig
	}
	if err := os.Rename(tmp, filepath.Join(profile, "providers.json")); err != nil {
		_ = os.Remove(tmp)
		return errConfig
	}
	return nil
}

func (r Runtime) manageProviders(input ProviderInput) ([]Profile, error) {
	if ensureProfile(r.Profile) != nil {
		return nil, errConfig
	}
	unlock, err := lockProvidersFile(r.Profile)
	if err != nil {
		return nil, err
	}
	defer unlock()

	models, err := r.storedModels()
	if err != nil {
		return nil, err
	}

	var previous *storedModel
	filtered := make([]storedModel, 0, len(models))
	for _, entry := range models {
		if input.ID != "" && entry.ID == input.ID {
			cp := entry
			previous = &cp
			continue
		}
		filtered = append(filtered, entry)
	}
	if input.ID != "" && previous == nil {
		return nil, errConfig
	}

	switch input.Type {
	case "save":
		if len(filtered) >= 32 {
			return nil, errConfig
		}
		endpoint := strings.TrimRight(strings.TrimSpace(input.BaseURL), "/")
		key := strings.TrimSpace(input.Key)
		if key == "" && previous != nil && previous.BaseURL == endpoint {
			key = previous.Key
		}
		api := input.API
		if api == "" {
			api = "openai-completions"
		}
		effort := input.ReasoningEffort
		if effort == "" {
			effort = "off"
		}
		fallbacks := input.FallbackIDs
		if fallbacks == nil && previous != nil {
			fallbacks = previous.FallbackIDs
		}
		validTargets := make(map[string]bool, len(filtered))
		for _, entry := range filtered {
			validTargets[entry.ID] = true
		}
		seenFB := make(map[string]bool, len(fallbacks))
		cleanFB := make([]string, 0, len(fallbacks))
		for _, fb := range fallbacks {
			if !modelID.MatchString(fb) || !validTargets[fb] || seenFB[fb] {
				return nil, errConfig
			}
			seenFB[fb] = true
			cleanFB = append(cleanFB, fb)
		}
		nextID, err := randomUUIDv4()
		if err != nil {
			return nil, errConfig
		}
		candidate := storedModel{
			Profile: Profile{
				ID:               nextID,
				Name:             strings.TrimSpace(input.Name),
				Model:            strings.TrimSpace(input.Model),
				API:              api,
				BaseURL:          endpoint,
				ContextWindow:    input.ContextWindow,
				HasKey:           key != "",
				ReasoningEffort:  effort,
				FallbackIDs:      cleanFB,
				DisableWebSearch: input.DisableWebSearch,
			},
			Key: key,
		}
		if !candidate.valid() {
			return nil, errConfig
		}
		if previous != nil {
			remapTo := ""
			if previous.BaseURL == candidate.BaseURL {
				remapTo = nextID
			}
			filtered = rewriteFallbackReferences(filtered, previous.ID, remapTo)
		}
		models = append([]storedModel{candidate}, filtered...)
	case "remove":
		if previous == nil {
			return nil, errConfig
		}
		models = rewriteFallbackReferences(filtered, previous.ID, "")
	default:
		return nil, errConfig
	}

	if err := writeProvidersAtomically(r.Profile, models); err != nil {
		return nil, err
	}
	return publicProfiles(models), nil
}

func startBuiltin(_ context.Context, j job) (session, error) {
	p, err := j.runtime.modelByID(j.source)
	if err != nil {
		return nil, err
	}
	if !j.folder.valid() {
		return nil, errProject
	}
	return &goSession{model: p, done: make(chan struct{})}, nil
}

func (r Runtime) probeRust(ctx context.Context, v ProviderInput) (ProviderProbeResult, error) {
	end := strings.TrimRight(strings.TrimSpace(v.BaseURL), "/")
	key := strings.TrimSpace(v.Key)
	if v.ID != "" {
		old, err := r.modelByID(v.ID)
		if err != nil {
			return ProviderProbeResult{}, err
		}
		if key == "" && old.BaseURL == end {
			key = old.Key
		}
	}
	api, effort := v.API, v.ReasoningEffort
	if api == "" {
		api = "openai-completions"
	}
	if effort == "" {
		effort = "off"
	}
	name := strings.TrimSpace(v.Name)
	if name == "" {
		name = "probe"
	}
	model := storedModel{
		Profile: Profile{
			ID:              strings.Repeat("0", 36),
			Name:            name,
			Model:           strings.TrimSpace(v.Model),
			API:             api,
			BaseURL:         end,
			ContextWindow:   v.ContextWindow,
			ReasoningEffort: effort,
		},
		Key: key,
	}
	if !model.valid() {
		return ProviderProbeResult{}, errConfig
	}

	ctx, stop := context.WithTimeout(ctx, 20*time.Second)
	defer stop()
	lm, err := buildAIModel(model, wrapFetchWithRefusedParams(model.Model, buildAIMessageFetch()))
	if err != nil {
		return ProviderProbeResult{}, errConfig
	}
	started := time.Now()
	maxOut := 1
	maxRetries := 0
	callSettings := ai.CallSettings{MaxOutputTokens: &maxOut}
	if model.ReasoningEffort != "" && model.ReasoningEffort != "off" {
		callSettings.Reasoning = model.ReasoningEffort
	}
	res := ai.StreamText(ctx, ai.StreamTextOptions{
		Model: lm,
		PromptOptions: ai.PromptOptions{
			Messages: []ai.ModelMessage{ai.UserMessage("hi")},
		},
		CallSettings: callSettings,
		MaxRetries:   &maxRetries,
	})
	var probeErr error
	for part := range res.FullStream() {
		if part.Type == ai.PartError && part.Error != nil {
			probeErr = errConfig
		}
	}
	if probeErr != nil || ctx.Err() != nil {
		return ProviderProbeResult{}, errConfig
	}
	return ProviderProbeResult{OK: true, LatencyMs: int(time.Since(started).Milliseconds())}, nil
}
