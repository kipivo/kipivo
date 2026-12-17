package scheduler

import (
	"context"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/storage"
)

type chatDrafts interface {
	PendingSchedule(string, int64) (agent.ScheduleDraft, bool)
	DismissSchedule(string, string)
}

// Resolve an opaque handle against the current committed conversation. Form
// edits and final confirmation repeat this check, including after a switch
// away from and back to the same message.
func (s *Service) chatDraft(ctx context.Context, tx storage.Tx, source ScheduleSource) (agent.ScheduleDraft, error) {
	var none agent.ScheduleDraft
	if len(source.Unknown) != 0 || source.Draft != "" || !canonicalUUID(source.ProposalID) || source.ConversationID == "" {
		return none, invalid("invalid_input")
	}
	drafts, ok := s.runs.(chatDrafts)
	if !ok {
		return none, stale()
	}
	d, ok := drafts.PendingSchedule(source.ConversationID, source.SelectionRevision)
	if !ok || d.ID != source.ProposalID {
		return none, stale()
	}
	c, err := tx.Conversations().Get(ctx, source.ConversationID)
	if err != nil || c.BotID != d.BotID || c.SelectionRevision != d.Revision || c.ActiveLeafMessageID == nil || *c.ActiveLeafMessageID != d.LeafID {
		return none, stale()
	}
	run, err := tx.Runs().Get(ctx, d.RunID)
	if err != nil || run.Status != storage.RunStatusCompleted || run.Trigger != storage.TriggerInteractive || run.InputMessageID != d.InputID || run.ConversationID != c.ID || run.BotID != c.BotID {
		return none, stale()
	}
	return d, nil
}

func originalUserText(ctx context.Context, tx storage.Tx, conversationID, messageID string) (string, error) {
	msg, err := tx.Messages().Get(ctx, messageID)
	if err != nil || msg.ConversationID != conversationID || msg.Role != storage.RoleUser ||
		msg.CompletionState != storage.CompletionComplete || len(msg.Parts) != 1 || msg.Parts[0].Kind != storage.PartKindText {
		return "", stale()
	}
	return msg.Parts[0].Content, nil
}

// ChatProposal produces an editable local review of an already submitted
// turn. No model or tool is invoked. A prior user message is eligible only
// for the literal content of a follow-up with its own timing evidence.
func (s *Service) ChatProposal(ctx context.Context, source ScheduleSource) (ScheduleProposal, error) {
	d, err := s.chatDraft(ctx, s.store, source)
	if err != nil {
		return ScheduleProposal{}, err
	}
	draft, err := originalUserText(ctx, s.store, d.ConversationID, d.InputID)
	if err != nil {
		return ScheduleProposal{}, err
	}
	previous := ""
	if d.PreviousInputID != "" {
		previous, err = originalUserText(ctx, s.store, d.ConversationID, d.PreviousInputID)
		if err != nil {
			return ScheduleProposal{}, err
		}
	}
	zone := d.Reference.Location().String()
	read := translateProposal([]byte(d.Arguments), draft, previous, zone, d.ProviderID, d.ModelID, d.Reference)
	return s.propose(ctx, ScheduleResolve{Source: source, BotID: d.BotID}, read, s.now().UTC())
}

// DismissProposal invalidates every review of this proposal. A late dismissal
// cannot clear a newer turn or the user's next draft.
func (s *Service) DismissProposal(source ScheduleSource) error {
	if len(source.Unknown) != 0 || source.Draft != "" || !canonicalUUID(source.ProposalID) || source.ConversationID == "" {
		return invalid("invalid_input")
	}
	if drafts, ok := s.runs.(chatDrafts); ok {
		drafts.DismissSchedule(source.ConversationID, source.ProposalID)
	}
	return nil
}
