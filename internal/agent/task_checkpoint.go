package agent

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

const taskPolicyVersion = 1

type taskTarget struct {
	Target      WorkTarget
	Model       provider.ModelSpec
	Destination string
}

type planExecution struct {
	attempt   storage.TaskAttempt
	targets   []taskTarget
	adapters  []provider.Adapter
	spent     int
	inherited []storage.TaskCheckpoint
	answers   map[int]workAnswer
}

func taskDigest(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func taskChanged() error { return apperr.New(apperr.CodeContextChanged, "task.source_changed") }

type savedDestination interface {
	MatchesDestination(storage.ProviderRecord) bool
}

// Read settings through the caller's transaction during admission and dispatch.
func destinationDigest(ctx context.Context, repo storage.ProviderRepository, t WorkTarget, a provider.Adapter) (string, error) {
	rec, err := repo.Get(ctx, t.ProviderID)
	bound, configured := a.(savedDestination)
	if errors.Is(err, sql.ErrNoRows) {
		if configured {
			return "", taskChanged()
		}
		// The bundled fixture and in-process test adapters have no saved credentials.
		return taskDigest("local:" + t.ProviderID), nil
	}
	if err != nil {
		return "", err
	}
	if !configured || !bound.MatchesDestination(rec) {
		return "", taskChanged()
	}
	settings, err := repo.ModelSettings(ctx, t.ProviderID, t.ModelID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	advertised := false
	if errors.Is(err, sql.ErrNoRows) {
		advertised, err = repo.AdvertisesTools(ctx, t.ProviderID, t.ModelID)
		if err != nil {
			return "", err
		}
	}
	data, err := json.Marshal([]any{rec.ID, rec.Endpoint, rec.CredentialRef, rec.CreatedAt, settings, advertised})
	if err != nil {
		return "", err
	}
	return taskDigest(string(data)), nil
}

func (m *Manager) resolveTaskTargets(ctx context.Context, targets []WorkTarget) (*planExecution, error) {
	p := &planExecution{}
	for _, t := range targets {
		a, ok := m.getAdapter(t.ProviderID)
		if !ok {
			return nil, apperr.New(apperr.CodeProviderUnavailable, "provider.not_configured")
		}
		identity, err := destinationDigest(ctx, m.store.Providers(), t, a)
		if err != nil {
			return nil, err
		}
		spec, err := a.ResolveModel(ctx, t.ModelID)
		if err != nil {
			return nil, err
		}
		if spec.ProviderID != t.ProviderID || spec.ModelID != t.ModelID || spec.Capabilities.MaxOutputTokens <= 0 {
			return nil, taskChanged()
		}
		p.targets = append(p.targets, taskTarget{t, spec, identity})
		p.adapters = append(p.adapters, a)
	}
	return p, nil
}
func (p *planExecution) checkTarget(ctx context.Context, tx storage.Tx, i int) error {
	target := p.targets[i]
	id, err := destinationDigest(ctx, tx.Providers(), target.Target, p.adapters[i])
	if err != nil {
		return err
	}
	if id != target.Destination {
		return taskChanged()
	}
	return nil
}

func (a *runAdmitter) persistTask(ctx context.Context, tx storage.Tx, revision int64) error {
	p := a.task
	for i := range p.targets {
		if err := p.checkTarget(ctx, tx, i); err != nil {
			return err
		}
	}
	if p.attempt.TaskID == "" {
		targets, err := json.Marshal(p.targets)
		if err != nil {
			return err
		}
		p.attempt = storage.TaskAttempt{TaskID: "task_" + uuid.NewString(), Number: 1, ConversationID: a.runRecord.ConversationID,
			InputMessageID: a.runRecord.InputMessageID, PlanAnchor: a.work.PlanAnchor, PlanRevision: a.work.PlanRevision,
			PolicyVersion: taskPolicyVersion, TokenLimit: a.in.TokenLimit, Targets: targets}
	}
	p.attempt.RunID = a.runID
	p.attempt.SelectionRevision = revision
	a.work.task = p
	if err := tx.Tasks().CreateAttempt(ctx, p.attempt); err != nil {
		return err
	}
	if len(p.attempt.Graph) > 0 {
		return tx.Tasks().BindGraph(ctx, p.attempt, p.inherited)
	}
	return nil
}
