package agent

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

const (
	delegationPrefix   = "delegate_bot_"
	maxDelegations     = 4
	maxDepth           = 2
	maxDelegatedResult = 16 << 10
)

func isDelegation(name string) bool { return strings.HasPrefix(name, delegationPrefix) }
func unavailable() error            { return apperr.New(apperr.CodeToolDenied, "bot.delegation_unavailable") }

// The whole tree shares one budget. Only the path to this run is excluded
// from its catalog, so the same partnership works in either direction.
type teamBudget struct {
	mu    sync.Mutex
	tasks map[[32]byte]bool
}
type teamPath struct {
	run    storage.Run
	bots   []string
	budget *teamBudget
	job    *delegatedJob
}
type delegatedJob struct {
	direct  *recipient
	quote   *reference
	parent  *teamPath
	partner storage.BotPartner
	callID  string
	done    chan struct{}
	answer  string
}

func newTeamPath(run storage.Run, job *delegatedJob) *teamPath {
	if job == nil {
		return &teamPath{run: run, bots: []string{run.BotID}, budget: &teamBudget{tasks: make(map[[32]byte]bool)}}
	}
	return &teamPath{run: run, job: job, bots: append(slices.Clone(job.parent.bots), run.BotID), budget: job.parent.budget}
}

func (b *teamBudget) accept(target, task string, commit bool) bool {
	digest := sha256.Sum256([]byte(target + "\x00" + strings.Join(strings.Fields(task), " ")))
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.tasks) >= maxDelegations || b.tasks[digest] {
		return false
	}
	if commit {
		b.tasks[digest] = true
	}
	return true
}

// PendingDelegation exposes the exact handoff for review only while that
// particular approval is pending. Event history stores routing metadata only.
func (m *Manager) PendingDelegation(runID, callID string) string {
	m.mu.Lock()
	ar := m.active[runID]
	m.mu.Unlock()
	if ar == nil {
		return ""
	}
	ar.mu.Lock()
	defer ar.mu.Unlock()
	if ar.pending == nil || ar.pending.callID != callID || !isDelegation(ar.pending.toolName) {
		return ""
	}
	return ar.pending.task
}

func (m *Manager) partnerTools(ctx context.Context, bot, runID string) ([]tools.ToolSpec, error) {
	var path *teamPath
	m.mu.Lock()
	if active := m.active[runID]; active != nil {
		path = active.team
	}
	m.mu.Unlock()
	if path != nil && (len(path.bots) > maxDepth || bot != path.run.BotID) {
		return nil, nil
	}
	peers, err := m.store.Bots().Partners(ctx, bot)
	if err != nil {
		return nil, err
	}
	var specs []tools.ToolSpec
	for _, peer := range peers {
		if path != nil && slices.Contains(path.bots, peer.ID) {
			continue
		}
		specs = append(specs, m.partnerTool(path, peer))
	}
	return specs, nil
}

type taskInput struct {
	Task string `json:"task"`
}

func (m *Manager) partnerTool(path *teamPath, peer storage.BotPartner) tools.ToolSpec {
	hash := sha256.Sum256([]byte(fmt.Sprintf("%s/%s/%d", peer.Activation, peer.ID, peer.Revision)))
	name := fmt.Sprintf("%s%x", delegationPrefix, hash[:12])
	description := fmt.Sprintf("Bot %q. Specialty: %q.", peer.Name, peer.Specialty)
	destination := peer.DefaultModelRef
	if destination == "" && path != nil {
		destination = path.run.ProviderID + ":" + path.run.ModelID
	}
	return tools.ToolSpec{
		Name: name, Capability: tools.Capability(name), Description: description, MaxOutputBytes: maxDelegatedResult,
		SchemaJSON: []byte(`{"type":"object","properties":{"task":{"type":"string","minLength":1,"maxLength":4000,"description":"Self-contained task and expected deliverable for the partner. Exclude credentials and private context."}},"required":["task"],"additionalProperties":false}`),
		Validate: func(raw []byte) (tools.ValidatedCall, error) {
			var fields map[string]string
			if path == nil || len(raw) > 32<<10 || !utf8.Valid(raw) || json.Unmarshal(raw, &fields) != nil || len(fields) != 1 {
				return tools.ValidatedCall{}, unavailable()
			}
			task := strings.TrimSpace(fields["task"])
			if task == "" || utf8.RuneCountInString(task) > 4000 || strings.ContainsRune(task, 0) || !path.budget.accept(peer.ID, task, false) {
				return tools.ValidatedCall{}, unavailable()
			}
			canonical, _ := json.Marshal(taskInput{task})
			return tools.ValidatedCall{ToolName: name, Capability: tools.Capability(name), CanonicalJSON: canonical, ArgumentDigest: fmt.Sprintf("%x", sha256.Sum256(canonical)), DisplaySummary: peer.Name, Destination: destination}, nil
		},
		Dispatch: func(ctx context.Context, call tools.ValidatedCall) (tools.ToolResult, error) {
			var in taskInput
			if path == nil || call.CallID == "" || json.Unmarshal(call.CanonicalJSON, &in) != nil || !path.budget.accept(peer.ID, in.Task, true) {
				return tools.ToolResult{}, unavailable()
			}
			job := &delegatedJob{parent: path, partner: peer, callID: call.CallID, done: make(chan struct{})}
			return m.delegate(ctx, job, in.Task)
		},
	}
}

// Recheck the pair, receiver revision and parent in the same write transaction
// as conversation creation, child run admission and the durable parent link.
func (j *delegatedJob) prepare(ctx context.Context, tx storage.Tx, conversationID string) error {
	parent, err := tx.Runs().Get(ctx, j.parent.run.ID)
	if err != nil || parent.Trigger != storage.TriggerInteractive || parent.Status != storage.RunStatusRunning {
		return unavailable()
	}
	if j.direct != nil {
		if err := j.direct.check(ctx, tx, parent); err != nil {
			return err
		}
		if err := j.quote.check(ctx, tx, parent.ConversationID); err != nil {
			return err
		}
		if j.direct.session != nil {
			if j.direct.session.ID != conversationID {
				return unavailable()
			}
			return nil
		}
	} else {
		peers, err := tx.Bots().Partners(ctx, parent.BotID)
		if err != nil {
			return err
		}
		if !slices.Contains(peers, j.partner) {
			return unavailable()
		}
	}
	now := time.Now().UTC()
	return tx.Conversations().Create(ctx, storage.Conversation{ID: conversationID, BotID: j.partner.ID, Title: "协作 · " + j.partner.Name, SelectionRevision: 1, NextPosition: 1, LastActivityAt: now, CreatedAt: now})
}

func (m *Manager) delegate(ctx context.Context, job *delegatedJob, task string) (tools.ToolResult, error) {
	parent := job.parent.run
	providerID, modelID := parent.ProviderID, parent.ModelID
	if ref := job.partner.DefaultModelRef; ref != "" {
		var ok bool
		providerID, modelID, ok = strings.Cut(ref, ":")
		if !ok || providerID == "" || modelID == "" {
			return tools.ToolResult{}, unavailable()
		}
	}
	if ctx.Err() != nil {
		return tools.ToolResult{}, ctx.Err()
	}
	conversationID, revision := "conv_"+uuid.NewString(), int64(1)
	if job.direct != nil && job.direct.session != nil {
		conversationID, revision = job.direct.session.ID, job.direct.session.SelectionRevision
	}
	child, err := m.startRun(ctx, StartRunInput{
		ClientRequestID: "delegate_" + uuid.NewString(), ConversationID: conversationID,
		ExpectedRevision: revision, Intent: IntentSend, Content: task, ProviderID: providerID, ModelID: modelID, Trigger: storage.TriggerInteractive,
	}, job)
	if err != nil {
		return tools.ToolResult{}, err
	}
	select {
	case <-ctx.Done():
		return tools.ToolResult{}, ctx.Err()
	case <-job.done:
	}
	run, err := m.store.Runs().Get(ctx, child)
	if err != nil || run.Status != storage.RunStatusCompleted || strings.TrimSpace(job.answer) == "" {
		return tools.ToolResult{}, apperr.New(apperr.CodeProviderUnavailable, "bot.delegation_failed")
	}
	return tools.ToolResult{Content: job.answer}, nil
}

func delegationResult(text string) string {
	if len(text) <= maxDelegatedResult {
		return text
	}
	const marker = "\n[truncated]"
	answer, _, _ := storage.TruncateUTF8(text, maxDelegatedResult-len(marker))
	return answer + marker
}
