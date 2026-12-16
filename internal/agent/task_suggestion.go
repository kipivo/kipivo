package agent

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

type taskTurn struct {
	Turn      int    `json:"turn"`
	User      string `json:"user"`
	Assistant string `json:"assistant"`
}

// SuggestTask never mutates the active plan or Bot memory. Only the explicit
// save and review operations can promote a draft to subsequent context.
func (m *Manager) SuggestTask(parent context.Context, id string, revision int64, providerID, modelID string) (TaskState, error) {
	var empty TaskState
	bad := apperr.New(apperr.CodeProviderUnavailable, "task.suggestion_unavailable")
	a, ok := m.getAdapter(providerID)
	if !ok || providerID == provider.FixtureProviderID || !validText(modelID, 512) {
		return empty, bad
	}
	ctx, cancel := context.WithTimeout(parent, 30*time.Second)
	defer cancel()
	src, err := m.taskSource(ctx, id, revision)
	if err != nil {
		return empty, err
	}
	spec, err := a.ResolveModel(ctx, modelID)
	if err != nil || spec.ProviderID != providerID || spec.ModelID != modelID || spec.Capabilities.MaxOutputTokens < 128 {
		return empty, bad
	}
	req := provider.Request{Model: spec}
	req.Snapshot.PlanRevision, req.Snapshot.PlanAnchor = src.plan.Revision, src.plan.Anchor
	// Only expose the count of eligible exchanges for budget probes.
	// Keep their original texts here until Bun asks for a projection.
	var sources []*storage.Message
	var replies []*storage.Message
	const maxTaskSources = 64 // hard limit on the data a single advisory request can expose
	for i := len(src.history) - 2; i >= 0 && len(sources) < maxTaskSources; i -= 2 {
		user, assistant := src.history[i], src.history[i+1]
		if _, ok := src.sources[user.ID]; !ok {
			continue
		}
		if !advisorySource(strings.TrimSpace(joinTextParts(user.Parts))) {
			continue
		}
		sources = append(sources, user)
		replies = append(replies, assistant)
	}
	w, err := openPolicy(ctx)
	if err != nil {
		return empty, err
	}
	defer w.Close()
	type taskChoice struct {
		Instructions, Plan, View                    string
		MaxOutput, Count, UserBytes, AssistantBytes int
		Overflow                                    bool
	}
	var users []string
	project := func(q taskChoice) (provider.Request, error) {
		if q.Count < 1 || q.Count > len(sources) || q.UserBytes < 1 || q.UserBytes > 8192 || q.AssistantBytes < 1 || q.AssistantBytes > 8192 || q.MaxOutput < 1 || q.MaxOutput > spec.Capabilities.MaxOutputTokens || !validText(q.Instructions, 8192) || len(q.Plan) > 65536 {
			return req, bad
		}
		r := req
		r.Instructions, r.MaxOutputTokens = q.Instructions, q.MaxOutput
		turns := make([]taskTurn, q.Count)
		users = make([]string, q.Count)
		for i := q.Count - 1; i >= 0; i-- {
			question := strings.TrimSpace(joinTextParts(sources[i].Parts))
			users[i], _, _ = storage.TruncateUTF8(question, q.UserBytes)
			answer := joinTextParts(replies[i].Parts)
			if privateNote.MatchString(answer) {
				answer = ""
			}
			snippet, _, _ := storage.TruncateUTF8(answer, q.AssistantBytes)
			turns[q.Count-1-i] = taskTurn{Turn: i + 1, User: users[i], Assistant: snippet}
			r.Snapshot.MessageIDs = append(r.Snapshot.MessageIDs, sources[i].ID, replies[i].ID)
		}
		payload, _ := json.Marshal(struct {
			Plan  string     `json:"plan,omitempty"`
			Turns []taskTurn `json:"turns"`
		}{q.Plan, turns})
		r.Messages = []provider.TurnMessage{{Role: storage.RoleUser, Content: string(payload)}}
		r.Snapshot.PlanView = q.View
		r.Snapshot.Omitted = len(src.history) - len(r.Snapshot.MessageIDs)
		return r, nil
	}
	args := map[string]any{"turns": len(sources), "plan": policyPlan(src.plan), "window": spec.Capabilities.ContextWindow, "output": spec.Capabilities.MaxOutputTokens, "margin": defaultSafetyMarginTokens}
	var q taskChoice
	err = decide(ctx, w, "task", args, &q, func(q taskChoice) (int, error) {
		r, e := project(q)
		if e != nil {
			return 0, e
		}
		n, e := a.EstimateTokens(ctx, r)
		if e != nil || n <= 0 {
			return 0, bad
		}
		return n, nil
	})
	if err != nil {
		return empty, err
	}
	if q.Overflow {
		return empty, apperr.New(apperr.CodeContextOverflow, "task.no_fitting_turn")
	}
	req, err = project(q)
	if err != nil {
		return empty, err
	}
	var reply strings.Builder
	invalid := false
	out := m.record(a, id, "", "plan", 0).Stream(ctx, req, func(ev provider.StreamEvent) error {
		if ev.Kind == provider.StreamEventUsage {
			return nil
		}
		if ev.Kind != provider.StreamEventTextDelta || reply.Len()+len(ev.TextDelta) > 16384 {
			invalid = true
			return bad
		}
		reply.WriteString(ev.TextDelta)
		return nil
	})
	if out.Err != nil {
		return empty, out.Err
	}
	if ctx.Err() != nil || invalid || out.StopReason != "stop" {
		return empty, bad
	}
	var raw struct {
		Goal    string
		Steps   []storage.PlanStep
		Notes   []suggestedNote
		Invalid bool
	}
	if err := decide(ctx, w, "draft", map[string]any{"reply": reply.String(), "users": users, "plan": policyPlan(src.plan)}, &raw, nil); err != nil {
		return empty, err
	}
	if raw.Invalid || len(raw.Steps) == 0 || len(raw.Steps) > 8 {
		return empty, bad
	}
	state := TaskState{Plan: src.plan, Candidates: src.verifyNotes(raw.Notes, sources, users, 4)}
	state.Plan.Goal, state.Plan.Steps = raw.Goal, raw.Steps
	if normalizePlan(&state.Plan) != nil {
		return empty, bad
	}
	// Only retain IDs for a one-to-one text match on this branch. Model
	// output cannot choose a previous step's identity or start a task.
	matched := map[string]bool{}
	for i := range state.Plan.Steps {
		step := &state.Plan.Steps[i]
		step.ID = ""
		active := step.InProgress
		step.InProgress = false
		for _, old := range src.plan.Steps {
			if old.ID != "" && !matched[old.ID] && old.Text == step.Text {
				step.ID = old.ID
				step.InProgress = active && old.InProgress && !step.Done
				matched[old.ID] = true
				break
			}
		}
	}
	return state, nil
}
