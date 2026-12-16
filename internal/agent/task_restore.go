package agent

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

type planKey struct {
	anchor   string
	revision int64
}

func planLineageError() error {
	return apperr.New(apperr.CodeStaleSelection, "task.plan_lineage")
}

// Revision numbers can restart when an edit moves from an answer to its
// question. Only explicit links in this conversation can establish descent.
func verifyPlanLine(ctx context.Context, repo storage.ConversationRepository, conversation string, current, pinned storage.TaskPlan) error {
	seen := make(map[planKey]bool)
	for depth := 0; depth < 1024; depth++ {
		key := planKey{current.Anchor, current.Revision}
		if current.Goal != pinned.Goal || current.Revision < 1 || seen[key] {
			return planLineageError()
		}
		seen[key] = true
		if key == (planKey{pinned.Anchor, pinned.Revision}) {
			if seen[planKey{pinned.ParentAnchor, pinned.ParentRevision}] {
				return planLineageError()
			}
			return nil
		}
		if current.ParentRevision < 1 {
			return planLineageError()
		}
		parent, err := repo.PlanVersion(ctx, conversation, current.ParentAnchor, current.ParentRevision)
		if err != nil {
			return err
		}
		current = parent
	}
	return planLineageError()
}

type TaskRestoreSource struct {
	Latest          TaskResumeSource `json:"latest"`
	HistoricalRunID string           `json:"historicalRunId"`
}

type TaskRestorePreview struct {
	Current     storage.TaskPlan `json:"current"`
	Historical  storage.TaskPlan `json:"historical"`
	PreviewHash string           `json:"previewHash"`
}

func (s TaskRestoreSource) inspect(ctx context.Context, tx storage.Tx) (TaskRestorePreview, storage.TaskAttempt, error) {
	var preview TaskRestorePreview
	var source storage.TaskAttempt
	latest := s.Latest
	if !latest.valid() || !validText(s.HistoricalRunID, 256) {
		return preview, source, taskChanged()
	}
	id := latest.ConversationID
	head, err := tx.Tasks().Attempt(ctx, id, latest.TaskID, "")
	if err != nil {
		return preview, source, err
	}
	if head.RunID != latest.SourceRunID {
		return preview, source, resumeConflict()
	}
	source, err = tx.Tasks().Attempt(ctx, id, latest.TaskID, s.HistoricalRunID)
	if err != nil {
		return preview, source, err
	}
	if source.Number >= head.Number || head.InputMessageID != source.InputMessageID {
		return preview, source, taskChanged()
	}
	for _, attempt := range []storage.TaskAttempt{head, source} {
		r, err := tx.Runs().Get(ctx, attempt.RunID)
		if err != nil {
			return preview, source, err
		}
		if r.ConversationID != id || r.InputMessageID != head.InputMessageID || !r.Status.IsTerminal() || r.Trigger != storage.TriggerInteractive {
			return preview, source, taskChanged()
		}
	}
	current, err := loadTask(ctx, tx, id, latest.ExpectedRevision)
	if err != nil {
		return preview, source, err
	}
	leaf := current.conv.ActiveLeafMessageID
	if leaf == nil {
		return preview, source, planLineageError()
	}
	if *leaf != head.InputMessageID {
		msg, err := tx.Messages().Get(ctx, *leaf)
		if err != nil {
			return preview, source, err
		}
		if msg.ParentMessageID == nil || *msg.ParentMessageID != head.InputMessageID || msg.Role != storage.RoleAssistant || msg.ProducingRunID == nil || *msg.ProducingRunID != head.RunID {
			return preview, source, planLineageError()
		}
	}
	pinned, err := loadPinnedPlan(ctx, tx, head)
	if err != nil {
		return preview, source, err
	}
	if err := verifyPlanLine(ctx, tx.Conversations(), id, current.plan, pinned.plan); err != nil {
		return preview, source, err
	}
	old, err := loadPinnedPlan(ctx, tx, source)
	if err != nil {
		return preview, source, err
	}
	if old.plan.Goal != current.plan.Goal {
		return preview, source, taskChanged()
	}
	preview.Current, preview.Historical = current.plan, old.plan
	data, err := json.Marshal([]any{"restore/v1", s, *leaf, preview.Current, preview.Historical})
	if err != nil {
		return preview, source, err
	}
	preview.PreviewHash = taskDigest(string(data))
	return preview, source, nil
}

func (m *Manager) PreviewTaskRestore(ctx context.Context, s TaskRestoreSource) (TaskRestorePreview, error) {
	var result TaskRestorePreview
	err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		preview, _, err := s.inspect(ctx, tx)
		if err == nil {
			result = preview
		}
		return err
	})
	return result, taskError(err)
}

// Restore only edits the selected plan. No worker, call, grant or budget change.
func (m *Manager) RestoreTaskPlan(ctx context.Context, s TaskRestoreSource, hash string) (storage.TaskPlan, error) {
	var result storage.TaskPlan
	err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		preview, source, err := s.inspect(ctx, tx)
		if err != nil {
			return err
		}
		if hash != preview.PreviewHash {
			return resumeConflict()
		}
		current := preview.Current
		plan := preview.Historical
		plan.Steps = append([]storage.PlanStep{}, plan.Steps...)
		present := make(map[string]bool)
		for _, step := range current.Steps {
			present[step.ID] = true
		}
		for i, step := range plan.Steps {
			if !present[step.ID] {
				plan.Steps[i].ID = "step_" + uuid.NewString()
			}
		}
		conv, err := tx.Conversations().Get(ctx, source.ConversationID)
		if err != nil {
			return err
		}
		plan.ParentAnchor, plan.ParentRevision = current.Anchor, current.Revision
		plan.Anchor, plan.Revision = *conv.ActiveLeafMessageID, current.Revision+1
		if err := tx.Conversations().SavePlan(ctx, source.ConversationID, plan); err != nil {
			return err
		}
		if err := tx.Tasks().RecordRestore(ctx, source, plan, preview.Historical); err != nil {
			return err
		}
		result = plan
		return nil
	})
	if err != nil {
		return storage.TaskPlan{}, taskError(err)
	}
	return result, nil
}
