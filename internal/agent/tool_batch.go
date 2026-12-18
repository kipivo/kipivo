package agent

import (
	"context"
	"strings"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/tools"
)

type preparedTool struct {
	call tools.ValidatedCall
	spec tools.ToolSpec
	exec tools.Executor
}
type toolOutcome struct {
	value tools.ToolResult
	err   error
}

func (p *piRun) tools(ctx context.Context, refs []piworker.ToolRef) ([]string, error) {
	if len(refs) == 0 {
		return nil, piworker.ErrProtocol
	}
	team := isDelegation(refs[0].Name)
	bg := context.Background()
	slots := make([]*toolExchange, len(refs))
	previous := -1
	for i, r := range refs {
		idx, ok := p.waiting[r.ID]
		if !ok || idx <= previous || p.exchanges[idx].proposal.ToolName != r.Name || isDelegation(r.Name) != team {
			return nil, piworker.ErrProtocol
		}
		if len(refs) > 1 && !team && r.Name != "web_search" && r.Name != "fetch_content" && !strings.HasPrefix(r.Name, "read_skill_") {
			return nil, piworker.ErrProtocol
		}
		previous = idx
		slots[i] = &p.exchanges[idx]
		delete(p.waiting, r.ID)
	}
	proposalOnly := true
	for _, x := range slots {
		if !isProposalTool(x.proposal.ToolName) {
			proposalOnly = false
			break
		}
	}
	if proposalOnly {
		// UI proposals are format acknowledgements. No tool executor,
		// permission change, model follow-up or durable side effect results.
		values := make([]string, len(slots))
		for i, x := range slots {
			switch x.proposal.ToolName {
			case memoryTool:
				if quote := p.proposedMemory(x.proposal.ArgumentsJSON); quote != "" {
					p.memoryQuote = quote
					x.content = `{"status":"review_required","next":"finish reply"}`
				} else {
					x.content = `{"status":"ignored","errorCode":"INVALID_ARGUMENTS"}`
				}
			case nextStepsTool:
				if steps := proposedNextSteps(x.proposal.ArgumentsJSON); len(steps) != 0 {
					p.nextSteps = append([]string(nil), steps...)
					x.content = `{"status":"review_required","next":"finish reply"}`
				} else {
					x.content = `{"status":"ignored","errorCode":"INVALID_ARGUMENTS"}`
				}
			default:
				x.content = `{"status":"review_required"}`
			}
			values[i] = x.content
		}
		return values, nil
	}
	s := p.state
	jobs := make([]preparedTool, len(refs))
	var reviews []tools.ValidatedCall
	values := make([]string, len(refs))
	var ids []string
	var indices []int
	flush := func() error {
		if len(ids) == 0 {
			return nil
		}
		if j := s.scheduled; j != nil {
			if _, err := ScheduleConfig(ctx, p.manager.store, j.def, p.request.Model); err != nil {
				s.runBlocked = true
				return err
			}
		}
		if err := p.manager.store.Conversations().ValidateSources(ctx, p.run.ConversationID, s.sources); err != nil {
			return err
		}
		outcomes := make([]toolOutcome, len(indices))
		err := runWave(ctx, p.active, ids, nil, func(child context.Context, k int) toolOutcome {
			j := jobs[indices[k]]
			var o toolOutcome
			if j.spec.Dispatch != nil {
				o.value, o.err = j.spec.Dispatch(child, j.call)
			} else {
				o.value, o.err = j.exec.Execute(tools.WithProviderID(child, p.run.ProviderID), j.call, j.spec)
			}
			return o
		}, func(k int, o toolOutcome, cancelled bool) error {
			if cancelled {
				o = toolOutcome{err: apperr.New(apperr.CodeRunCancelled, "run.cancelled")}
			}
			outcomes[k] = o
			return nil
		})
		if err != nil {
			return err
		}
		// Keep committed tool results and follow-up pairs in proposal order.
		for k, o := range outcomes {
			i := indices[k]
			text, e := p.manager.commitTool(bg, p.active, s, jobs[i].call, o.value, o.err)
			if e != nil {
				return e
			}
			if s.scheduled != nil && jobs[i].call.Capability == tools.CapWebSearch && o.err == nil && len(o.value.Sources) > 0 && strings.TrimSpace(o.value.Content) != "" {
				s.hasSearchEvidence = true
			}
			values[i] = text
		}
		indices = nil
		ids = nil
		return nil
	}
	for i, x := range slots {
		v, blocked, err := p.manager.handleToolProposal(ctx, bg, p.active, s, &x.proposal, &jobs[i], flush)
		if blocked {
			s.runBlocked = true
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		if jobs[i].call.CallID == "" {
			values[i] = v
			continue
		}
		if team {
			reviews = append(reviews, jobs[i].call)
		} else {
			ids = append(ids, jobs[i].call.CallID)
			indices = append(indices, i)
		}
	}
	outcomes, err := p.manager.reviewTeam(ctx, p.active, s, reviews)
	if err != nil {
		return nil, err
	}
	if team {
		for i, j := range jobs {
			if j.call.CallID == "" {
				continue
			}
			switch outcomes[j.call.CallID] {
			case teamAllowed:
				ids = append(ids, j.call.CallID)
				indices = append(indices, i)
			case teamExpired:
				values[i] = `{"status":"expired","errorCode":"APPROVAL_EXPIRED"}`
			default:
				values[i] = `{"status":"denied","errorCode":"TOOL_DENIED"}`
			}
		}
	}
	if err := flush(); err != nil {
		return nil, err
	}
	for i, x := range slots {
		x.content = values[i]
	}
	return values, nil
}
