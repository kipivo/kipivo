package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"time"

	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

type planView struct{ Name, Text string }

func joinSection(base, section string) string {
	if base == "" {
		return section
	}
	if section == "" {
		return base
	}
	return base + "\n\n" + section
}

type fileChoice struct{ Index, Bytes int }

type layerChoice struct {
	View     int
	Files    []fileChoice
	Notes    []int
	Overflow bool
}

type managedFile struct {
	attachment storage.Attachment
	body       string
	total      int
	loaded     bool
}

// Only the host can resolve a managed path. Read a source once, even when
// the worker requests several progressively smaller excerpts.
func (f *managedFile) section(limit int) (string, bool) {
	att := f.attachment
	if !f.loaded {
		f.loaded = true
		f.body = att.Excerpt
		f.total = max(int(att.SizeBytes), len(f.body))
		if att.StoragePath != "" {
			if raw, e := os.ReadFile(att.StoragePath); e == nil {
				f.body = strings.TrimSpace(string(raw))
				f.total = len(f.body)
			}
		}
	}
	excerpt, _, _ := storage.TruncateUTF8(f.body, limit)
	if excerpt == "" && f.total > 0 {
		return "", false
	}
	name := strings.NewReplacer("\r", " ", "\n", " ", `"`, "'", "<", "", ">", "").Replace(att.Name)
	section := fmt.Sprintf("\n<attached_file name=\"%s\" meta=\"[included: %d of %d bytes", name, len(excerpt), f.total)
	if len(excerpt) < f.total {
		section += fmt.Sprintf("; %d bytes omitted", f.total-len(excerpt))
	}
	section += "]\">\n" + strings.ReplaceAll(excerpt, "</attached_file", "<\\/attached_file") + "\n</attached_file>"
	return section, len(excerpt) < f.total
}

func selectLayers(ctx context.Context, w *piworker.Session, estimate TokenEstimator, core provider.Request, plan storage.TaskPlan, mems []storage.BotMemory, files []storage.Attachment, scope requestScope) (provider.Request, []planView, error) {
	var guide layerGuide
	args := map[string]any{
		"web": scope.Tools.WebSearch.available(), "fetch": scope.Tools.WebFetch.available(),
		"delegate": scope.Tools.Delegation.available(), "child": scope.child, "plan": policyPlan(plan),
		"memory": scope.Proposals.Memory, "nextSteps": scope.Proposals.NextSteps,
	}
	if scope.Proposals.Schedule {
		args["schedule"] = map[string]string{"reference": scope.clock.Format(time.RFC3339), "weekday": scope.clock.Weekday().String(), "timezone": scope.clock.Location().String()}
	}
	if err := decide(ctx, w, "guidance", args, &guide, nil); err != nil {
		return core, nil, err
	}
	if scope.Proposals.Schedule {
		tool, ok := guide.Schedule.definition(proposalTool)
		if !ok {
			return core, nil, policyError(ctx, piworker.ErrProtocol)
		}
		core.Tools = append(core.Tools, tool)
	}
	if scope.Proposals.Memory {
		memory, ok := guide.Memory.definition(memoryTool)
		if !ok {
			return core, nil, policyError(ctx, piworker.ErrProtocol)
		}
		core.Tools = append(core.Tools, memory)
	}
	if scope.Proposals.NextSteps {
		next, ok := guide.NextSteps.definition(nextStepsTool)
		if !ok {
			return core, nil, policyError(ctx, piworker.ErrProtocol)
		}
		core.Tools = append(core.Tools, next)
	}
	if !validText(guide.SkillHint, 1024) || !validText(guide.DelegateHint, 1024) {
		return core, nil, policyError(ctx, piworker.ErrProtocol)
	}
	for i, def := range core.Tools {
		switch {
		case isDelegation(def.Name):
			core.Tools[i].Description = guide.DelegateHint + " " + def.Description
		case strings.HasPrefix(def.Name, "read_skill_"):
			core.Tools[i].Description = guide.SkillHint + " " + def.Description
		}
	}
	views := guide.Views
	if len(views) == 0 || len(views) > 4 || len(guide.Instructions) > 8192 || !validText(guide.FileLabel, 1024) || !validText(guide.NoteLabel, 1024) {
		return core, nil, policyError(ctx, piworker.ErrProtocol)
	}
	core.Instructions = joinSection(core.Instructions, guide.Instructions)
	names := make([]string, len(views))
	for i, v := range views {
		switch v.Name {
		case "", "full", "goal", "next", "omitted":
		default:
			return core, nil, policyError(ctx, piworker.ErrProtocol)
		}
		if len(v.Text) > 65536 {
			return core, nil, policyError(ctx, piworker.ErrProtocol)
		}
		names[i] = v.Name
		views[i].Text = joinSection(core.Instructions, v.Text)
	}
	capacity := resolveInputCapacity(core.Model.Capabilities)
	snapshot := &core.Snapshot
	snapshot.PlanAnchor, snapshot.PlanRevision = plan.Anchor, plan.Revision
	snapshot.InputCapacity, snapshot.Counter = capacity, core.Model.TokenCounter
	snapshot.MemoryOmitted, snapshot.AttachmentOmitted = len(mems), len(files)
	sizes := make([]int, len(files))
	managed := make([]managedFile, len(files))
	for i, att := range files {
		sizes[i] = max(1, int(att.SizeBytes), len(att.Excerpt))
		managed[i].attachment = att
	}
	sources := layerSources{core: core, guide: guide, files: managed, sizes: sizes, mems: mems}
	var q layerChoice
	err := decide(ctx, w, "layers", map[string]any{"capacity": capacity, "views": names, "files": sizes, "memories": len(mems)}, &q, func(q layerChoice) (int, error) {
		r, e := sources.render(q)
		if e != nil {
			return 0, e
		}
		return estimate(ctx, r)
	})
	if err != nil {
		return core, nil, err
	}
	if q.Overflow {
		return core, nil, overflow()
	}
	r, err := sources.render(q)
	if err != nil || q.View < 0 {
		return core, nil, policyError(ctx, piworker.ErrProtocol)
	}
	return r, views[q.View:], nil
}

type layerGuide struct {
	Schedule, Memory, NextSteps        *policyTool
	SkillHint, DelegateHint            string
	Instructions, FileLabel, NoteLabel string
	Views                              []planView
}

type layerSources struct {
	core  provider.Request
	guide layerGuide
	files []managedFile
	sizes []int
	mems  []storage.BotMemory
}

// Reject forged, reordered or duplicated source selectors. Each estimate
// starts from the immutable core, even if the previous probe was too large.
func (src layerSources) render(q layerChoice) (provider.Request, error) {
	r := src.core
	s := &r.Snapshot
	views := src.guide.Views
	if q.View < -1 || q.View >= len(views) || q.View < 0 && (len(q.Files) > 0 || len(q.Notes) > 0) {
		return r, piworker.ErrProtocol
	}
	if q.View >= 0 {
		r.Instructions = views[q.View].Text
		s.PlanView = views[q.View].Name
	}
	var text strings.Builder
	text.WriteString(r.Instructions)
	label := func(value string) {
		if text.Len() > 0 {
			text.WriteString("\n\n")
		}
		text.WriteString(value)
	}
	previous := -1
	for _, file := range q.Files {
		i := file.Index
		if i <= previous || i >= len(src.files) || file.Bytes < 1 || file.Bytes > src.sizes[i] {
			return r, piworker.ErrProtocol
		}
		previous = i
		part, trimmed := src.files[i].section(file.Bytes)
		if part == "" {
			continue
		}
		if len(s.AttachmentIDs) == 0 {
			label(src.guide.FileLabel)
		}
		text.WriteString(part)
		s.AttachmentIDs = append(s.AttachmentIDs, src.files[i].attachment.ID)
		s.AttachmentOmitted--
		if trimmed {
			s.AttachmentTrimmed++
		}
	}
	previous = len(src.mems)
	for _, i := range q.Notes {
		if i < 0 || i >= previous {
			return r, piworker.ErrProtocol
		}
		previous = i
		if len(s.MemoryIDs) == 0 {
			label(src.guide.NoteLabel)
		}
		data, _ := json.Marshal(src.mems[i].Content)
		text.WriteString("\n- ")
		text.Write(data)
		s.MemoryIDs = append(s.MemoryIDs, src.mems[i].ID)
		s.MemoryOmitted--
	}
	r.Instructions = text.String()
	return r, nil
}
