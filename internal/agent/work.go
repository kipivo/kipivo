package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

type WorkTarget struct {
	ProviderID  string  `json:"providerId"`
	ModelID     string  `json:"modelId"`
	InputPrice  float64 `json:"inputPrice,omitempty"`
	OutputPrice float64 `json:"outputPrice,omitempty"`
}
type WorkOptions struct {
	Mode         string       `json:"mode"`
	Targets      []WorkTarget `json:"targets"`
	PlanAnchor   string       `json:"planAnchor,omitempty"`
	PlanRevision int64        `json:"planRevision,omitempty"`
}
type workPlan struct {
	task *planExecution
	WorkOptions
	prompt string
	plan   storage.TaskPlan
}
type workJob struct {
	Kind, Instructions string
	Step, Target       int
	MinResults         int
	Needs              []int
}
type workAnswer struct {
	dispatch *taskDispatch
	text     string
	usage    *provider.Usage
	err      error
	duration int64
}

func (o WorkOptions) valid(in StartRunInput) bool {
	n := len(o.Targets)
	if n < 1 || n > 4 || !validText(strings.TrimSpace(in.Content), 64000) || addressed(in.Content) || strings.HasPrefix(strings.TrimSpace(in.Content), "/") {
		return false
	}
	switch o.Mode {
	case "plan":
		if o.PlanRevision < 1 || n > 2 {
			return false
		}
	case "assist", "route":
		if n != 2 {
			return false
		}
	case "compare", "synthesize":
		if n < 2 {
			return false
		}
	default:
		return false
	}
	if o.Mode != "plan" && (o.PlanRevision != 0 || o.PlanAnchor != "") {
		return false
	}
	if o.Targets[0].ProviderID != in.ProviderID || o.Targets[0].ModelID != in.ModelID {
		return false
	}
	seen := map[[2]string]bool{}
	for _, t := range o.Targets {
		k := [2]string{t.ProviderID, t.ModelID}
		if seen[k] || !validText(t.ProviderID, 256) || !validText(t.ModelID, 512) || strings.ContainsAny(t.ModelID+t.ProviderID, "\r\n") || strings.TrimSpace(t.ModelID) != t.ModelID {
			return false
		}
		for _, price := range []float64{t.InputPrice, t.OutputPrice} {
			if math.IsNaN(price) || price < 0 || price > 1000000 {
				return false
			}
		}
		seen[k] = true
	}
	return true
}

func loadWork(ctx context.Context, tx storage.Tx, in StartRunInput) (*workPlan, error) {
	p := &workPlan{WorkOptions: *in.Work, prompt: strings.TrimSpace(in.Content)}
	p.Targets = slices.Clone(p.Targets)
	if p.Mode == "plan" {
		s, err := loadTask(ctx, tx, in.ConversationID, in.ExpectedRevision)
		if err != nil {
			return nil, err
		}
		ids := map[string]bool{}
		for _, step := range s.plan.Steps {
			if step.ID == "" || ids[step.ID] {
				return nil, apperr.New(apperr.CodeRequestConflict, "task.plan_changed")
			}
			ids[step.ID] = true
		}
		if s.plan.Revision != p.PlanRevision || s.plan.Anchor != p.PlanAnchor || normalizePlan(&s.plan) != nil || !slices.ContainsFunc(s.plan.Steps, func(step storage.PlanStep) bool { return !step.Done }) {
			return nil, apperr.New(apperr.CodeRequestConflict, "task.plan_changed")
		}
		p.plan = s.plan
	}
	return p, nil
}

// A worker can only schedule reviewed tasks for the selected recipients.
// Data from a sibling is private unless a declared dependency allows it.
func (p *workPlan) validate(waves [][]workJob) bool {
	seen := map[int]bool{}
	n := len(p.Targets)
	expected := n
	if p.Mode == "synthesize" {
		expected++
	}
	if p.Mode == "route" {
		expected = 1
	}
	if p.Mode == "plan" {
		expected = 0
		for _, s := range p.plan.Steps {
			if !s.Done {
				expected++
			}
		}
	}
	for _, wave := range waves {
		if len(wave) < 1 || len(wave) > 4 {
			return false
		}
		for _, j := range wave {
			if j.Target < 0 || j.Target >= n || j.Step < 1 || seen[j.Step] || !validText(j.Instructions, 4096) {
				return false
			}
			var deps []int
			switch p.Mode {
			case "plan":
				if j.Step > len(p.plan.Steps) || p.plan.Steps[j.Step-1].Done || j.Kind != "plan_step" {
					return false
				}
				for _, d := range p.plan.Steps[j.Step-1].DependsOn {
					if !p.plan.Steps[d-1].Done {
						deps = append(deps, d)
					}
				}
			case "synthesize", "compare":
				if j.Step == n+1 && p.Mode == "synthesize" {
					if j.Target != 0 || j.Kind != "synthesis" {
						return false
					}
					for i := 1; i <= n; i++ {
						deps = append(deps, i)
					}
				} else if j.Kind != "compare" || j.Step != j.Target+1 {
					return false
				}
			case "route":
				if j.Step != 1 || j.Kind != "route" {
					return false
				}
			case "assist":
				if j.Step != j.Target+1 || j.Kind != []string{"answer", "assistant"}[j.Target] {
					return false
				}
			}
			if p.Mode == "plan" && (j.MinResults != len(deps) || len(deps) > 0 && j.Target != 0) {
				return false
			}
			if !slices.Equal(j.Needs, deps) || j.MinResults < min(1, len(deps)) || j.MinResults > len(deps) {
				return false
			}
			for _, d := range deps {
				if !seen[d] {
					return false
				}
			}
		}
		for _, j := range wave {
			if seen[j.Step] {
				return false
			}
			seen[j.Step] = true
		}
	}
	return expected > 0 && len(seen) == expected
}

func (m *Manager) executeWork(ctx context.Context, ar *activeRun, s *runExecutionState) provider.Outcome {
	err := m.runWork(ctx, ar, s)
	if ctx.Err() != nil {
		return provider.Outcome{Err: apperr.New(apperr.CodeRunCancelled, "run.cancelled")}
	}
	if err != nil {
		var ae *apperr.Error
		if errors.As(err, &ae) {
			return provider.Outcome{Err: ae}
		}
		return provider.Outcome{Err: apperr.New(errorCodeOr(err, apperr.CodeProviderUnavailable), "work.failed")}
	}
	return provider.Outcome{StopReason: "stop"}
}

func workJobTitle(j workJob) string {
	switch j.Kind {
	case "assistant":
		return "辅助检查"
	case "synthesis":
		return "综合回答"
	case "route":
		return "自动选模"
	case "plan_step":
		return fmt.Sprintf("计划步骤 %d", j.Step)
	default:
		return fmt.Sprintf("任务 %d", j.Step)
	}
}

func buildWorkWave(p *workPlan, wave []workJob, answers map[int]workAnswer) ([]string, []map[string]any, []string) {
	ids := make([]string, len(wave))
	events := make([]map[string]any, len(wave))
	inputs := make([]string, len(wave))
	for i, j := range wave {
		t := p.Targets[j.Target]
		ids[i] = "work_" + uuid.NewString()
		events[i] = map[string]any{
			"callId":         ids[i],
			"toolName":       "model_work",
			"displaySummary": workJobTitle(j),
			"destination":    t.ProviderID + ":" + t.ModelID,
			"needs":          j.Needs,
			"step":           j.Step,
		}
		inputs[i] = p.input(j, answers)
	}
	return ids, events, inputs
}

func formatWorkOutput(p *workPlan, rendered map[int]string, hasFailure bool) string {
	output := make([]string, 0, len(rendered)+1)
	for i := 1; i <= max(len(p.plan.Steps), len(p.Targets)+1); i++ {
		if text := rendered[i]; text != "" {
			output = append(output, text)
		}
	}
	if hasFailure {
		output = append(output, "部分任务未完成，请查看调用记录。")
	}
	return strings.Join(output, "\n\n")
}

func (m *Manager) commitWorkAnswer(
	bg context.Context,
	ar *activeRun,
	s *runExecutionState,
	p *workPlan,
	j workJob,
	baseEvent map[string]any,
	input string,
	r workAnswer,
	cancelled bool,
	answers map[int]workAnswer,
	rendered map[int]string,
) (branchErr error, fatalErr error) {
	if cancelled {
		r.text = ""
		r.err = apperr.New(apperr.CodeRunCancelled, "run.cancelled")
	}

	event := maps.Clone(baseEvent)
	event["durationMs"] = r.duration
	event["status"] = "completed"
	t := p.Targets[j.Target]
	if r.err != nil {
		branchErr = r.err
		code := errorCodeOr(r.err, apperr.CodeProviderUnavailable)
		event["status"] = "failed"
		event["errorCode"] = code
		if input == "" && !cancelled {
			event["status"] = "blocked"
		} else if code == apperr.CodeRunCancelled {
			event["status"] = "cancelled"
		}
	}
	if u := r.usage; u != nil {
		if u.InputTokens != nil && u.OutputTokens != nil {
			event["tokens"] = *u.InputTokens + *u.OutputTokens
			if !u.Estimated && (t.InputPrice > 0 || t.OutputPrice > 0) {
				event["cost"] = (float64(*u.InputTokens)*t.InputPrice + float64(*u.OutputTokens)*t.OutputPrice) / 1e6
			}
		}
	}
	if p.task != nil {
		fatalErr = m.commitTaskAnswer(bg, ar, s, j, r, event)
	} else {
		var events []runEvent
		if r.usage != nil {
			events = append(events, runEvent{storage.EventUsage, usagePayload(j.Step, r.usage)})
		}
		events = append(events, runEvent{storage.EventToolFinished, event})
		fatalErr = m.commitRunEvents(bg, ar, s, nil, events...)
	}
	if fatalErr == nil {
		answers[j.Step] = r
		if r.err == nil {
			rendered[j.Step] = renderWorkStep(p, j, r.text)
		}
	}
	return branchErr, fatalErr
}

func renderWorkStep(p *workPlan, j workJob, text string) string {
	if p.Mode == "route" {
		return text
	}
	return fmt.Sprintf("### %s · %s\n\n%s", workJobTitle(j), p.Targets[j.Target].ModelID, text)
}

func (p *workPlan) schedule(ctx context.Context, worker *piworker.Session) ([][]workJob, error) {
	var graph struct{ Waves [][]workJob }
	args := map[string]any{"mode": p.Mode, "prompt": p.prompt, "count": len(p.Targets), "plan": policyPlan(p.plan)}
	if err := decide(ctx, worker, "work", args, &graph, nil); err != nil {
		return nil, err
	}
	if !p.validate(graph.Waves) {
		return nil, piworker.ErrProtocol
	}

	return graph.Waves, nil
}

func (m *Manager) runWork(ctx context.Context, ar *activeRun, s *runExecutionState) error {
	p, run := ar.work, ar.team.run
	waves, err := p.schedule(ctx, s.worker)
	if err != nil {
		return err
	}
	bg := context.Background()
	if p.task != nil {
		if err := m.bindTaskGraph(ctx, p, waves); err != nil {
			return err
		}
	}
	answers := map[int]workAnswer{}
	rendered := map[int]string{}
	var lastErr error
	for _, wave := range waves {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if p.task != nil {
			var todo []workJob
			for _, j := range wave {
				if prior, ok := p.task.answers[j.Step]; ok {
					answers[j.Step] = prior
					rendered[j.Step] = renderWorkStep(p, j, prior.text)
				} else {
					todo = append(todo, j)
				}
			}
			wave = todo
			if len(wave) == 0 {
				continue
			}
		}
		ids, events, inputs := buildWorkWave(p, wave, answers)
		// Only a shared token cap requires ordered preparation. Otherwise
		// resolve models and count their inputs concurrently as well.
		ordered := ar.team.budget.tokens.limit > 0
		slots := make([]struct {
			call preparedCall
			err  *apperr.Error
		}, len(wave))
		prepareCall := func(child context.Context, i int) {
			slots[i].call, slots[i].err = m.prepareWorkCall(child, run, p, wave[i], inputs[i], ids[i], len(wave)-i)
		}
		prepare := func(children []context.Context) error {
			if p.task != nil {
				if err := m.requestTaskWave(bg, ar, s, wave, ids, events); err != nil {
					return err
				}
			} else {
				requests := make([]runEvent, len(events))
				for i, event := range events {
					requests[i] = runEvent{storage.EventToolRequested, event}
				}
				if err := m.commitRunEvents(bg, ar, s, nil, requests...); err != nil {
					return err
				}
			}
			if ordered {
				for i, child := range children {
					prepareCall(child, i)
				}
			}
			return nil
		}
		err := runWave(ctx, ar, ids, prepare, func(child context.Context, i int) workAnswer {
			if !ordered {
				prepareCall(child, i)
			}
			if slots[i].err != nil {
				return workAnswer{err: slots[i].err}
			}
			start := time.Now()
			r := workCall(child, slots[i].call)
			r.duration = time.Since(start).Milliseconds()
			return r
		}, func(i int, r workAnswer, cancelled bool) error {
			branchErr, fatalErr := m.commitWorkAnswer(bg, ar, s, p, wave[i], events[i], inputs[i], r, cancelled, answers, rendered)
			if branchErr != nil {
				lastErr = branchErr
			}
			return fatalErr
		})
		if err != nil {
			return err
		}
	}
	if len(rendered) == 0 {
		return lastErr
	}
	return m.appendAssistantDelta(bg, ar, run, s, formatWorkOutput(p, rendered, lastErr != nil))
}

func (p *workPlan) input(j workJob, answers map[int]workAnswer) string {
	if j.Kind != "plan_step" && j.Kind != "synthesis" {
		return p.prompt
	}
	data := struct {
		Task    string         `json:"task"`
		Goal    string         `json:"goal,omitempty"`
		Step    string         `json:"step,omitempty"`
		Results map[int]string `json:"results"`
		Missing []int          `json:"missing,omitempty"`
	}{Task: p.prompt, Results: map[int]string{}}
	if j.Kind == "plan_step" {
		data.Goal = p.plan.Goal
		data.Step = p.plan.Steps[j.Step-1].Text
	}
	for _, d := range j.Needs {
		if prior, ok := answers[d]; !ok || prior.err != nil {
			data.Missing = append(data.Missing, d)
		} else {
			data.Results[d] = prior.text
		}
	}
	if len(data.Results) < j.MinResults {
		return ""
	}
	raw, err := json.Marshal(data)
	if err != nil {
		return ""
	}
	return string(raw)
}

func (p *workPlan) workRequest(run storage.Run, j workJob, input string, spec provider.ModelSpec) provider.Request {
	req := provider.Request{Model: spec, MaxOutputTokens: spec.Capabilities.MaxOutputTokens, Instructions: j.Instructions,
		Messages: []provider.TurnMessage{{Role: storage.RoleUser, Content: input}},
		Snapshot: storage.ContextSnapshot{MessageIDs: []string{run.InputMessageID}, PlanAnchor: p.PlanAnchor, PlanRevision: p.PlanRevision}}
	if p.task != nil {
		req.Snapshot.BotRevision = run.BotRevision
	}
	return req
}

func (m *Manager) prepareWorkCall(parent context.Context, run storage.Run, p *workPlan, j workJob, input, branch string, remaining int) (preparedCall, *apperr.Error) {
	if input == "" {
		return preparedCall{}, apperr.New(apperr.CodeContextChanged, "work.missing_dependency")
	}
	if parent.Err() != nil {
		return preparedCall{}, apperr.New(apperr.CodeRunCancelled, "run.cancelled")
	}
	ctx, cancel := context.WithTimeout(parent, 2*time.Minute)
	defer cancel()
	t := p.Targets[j.Target]
	a, ok := m.getAdapter(t.ProviderID)
	bad := apperr.New(apperr.CodeProviderUnavailable, "work.incomplete")
	if !ok {
		return preparedCall{}, bad
	}
	spec, err := a.ResolveModel(ctx, t.ModelID)
	if err != nil || spec.ModelID != t.ModelID || spec.ProviderID != t.ProviderID || outputReserve(spec.Capabilities) <= 0 {
		return preparedCall{}, bad
	}
	var d *taskDispatch
	if p.task != nil {
		target := p.task.targets[j.Target]
		if !target.acceptsModel(spec) {
			return preparedCall{}, apperr.New(apperr.CodeContextChanged, "task.model_changed")
		}
		// Always use the reviewed adapter. The database identity is checked at dispatch.
		spec = target.Model
		a = p.task.adapters[j.Target]
		hash, err := p.inputHash(j, input, run)
		if err != nil {
			return preparedCall{}, bad
		}
		d = &taskDispatch{task: p.task, target: j.Target, step: storage.TaskCheckpoint{StepID: p.plan.Steps[j.Step-1].ID, BranchID: branch, InputHash: hash}}
	}
	rec := m.record(a, run.ConversationID, run.ID, j.Kind, j.Step)
	rec.budgetShares = remaining
	if p.task != nil {
		// A lost receipt retains its full reservation. Leave one extra
		// share unspent so an automatic final step can be retried after
		// confirmation, subject to the same budget and dispatch floor.
		rec.budgetShares++
	}
	call, e := rec.prepare(ctx, p.workRequest(run, j, input, spec))
	call.task = d
	return call, e
}

func workCall(parent context.Context, call preparedCall) workAnswer {
	ctx, cancel := context.WithTimeout(parent, 2*time.Minute)
	defer cancel()
	bad := apperr.New(apperr.CodeProviderUnavailable, "work.incomplete")
	var b strings.Builder
	invalid := false
	call.adapter.validateText = func() bool { return !invalid && validText(strings.TrimSpace(b.String()), 128<<10) }
	out := call.dispatch(ctx, func(ev provider.StreamEvent) error {
		if ev.Kind == provider.StreamEventUsage {
			return nil
		}
		if ev.Kind != provider.StreamEventTextDelta || len(ev.TextDelta)+b.Len() > 128<<10 {
			invalid = true
			return bad
		}
		b.WriteString(ev.TextDelta)
		return nil
	})
	r := workAnswer{usage: out.Usage, dispatch: call.task}
	switch {
	case ctx.Err() == context.Canceled:
		r.err = apperr.New(apperr.CodeRunCancelled, "run.cancelled")
	case ctx.Err() != nil:
		r.err = apperr.New(apperr.CodeProviderTimeout, "provider.timeout")
	case out.Err != nil:
		r.err = out.Err
	default:
		r.text = strings.TrimSpace(b.String())
	}
	return r
}
