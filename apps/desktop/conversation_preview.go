package main

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"unicode"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

// ConversationPreview is the local, read-only summary used by the composer.
type ConversationPreview struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	BotName string `json:"botName"`
	Excerpt string `json:"excerpt"`
	Busy    bool   `json:"busy"`
}

// previewConversation looks up a pasted ID in the active profile, independently
// of sidebar pagination. The preview never grants permission to send or quote.
func (c *Chat) previewConversation(ctx context.Context, id string) (ConversationPreview, error) {
	_, store, err := c.readyRuns()
	if err != nil {
		return ConversationPreview{}, err
	}
	id = strings.TrimSpace(id)
	raw, ok := strings.CutPrefix(id, "conv_")
	parsed, err := uuid.Parse(raw)
	if !ok || err != nil || parsed.String() != raw {
		return ConversationPreview{}, apperr.New(apperr.CodeToolDenied, "bot.invalid_session")
	}
	var preview ConversationPreview
	err = store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		conv, err := tx.Conversations().Get(ctx, id)
		if errors.Is(err, sql.ErrNoRows) {
			return apperr.New(apperr.CodeStorageUnavailable, "chat.conversation_not_found")
		}
		if err != nil {
			return err
		}
		bot, err := tx.Bots().Get(ctx, conv.BotID)
		if err != nil {
			return err
		}
		active, err := tx.Runs().FindActiveByConversation(ctx, id)
		if err != nil {
			return err
		}
		preview = ConversationPreview{ID: id, Title: conv.Title, BotName: bot.Name, Busy: active != nil}
		// Follow only the selected branch, skipping interrupted replies and
		// display-only edits, just as the eventual read-only quote does.
		seen := make(map[string]bool)
		for leaf := conv.ActiveLeafMessageID; leaf != nil; {
			if seen[*leaf] {
				return apperr.New(apperr.CodeStorageUnavailable, "chat.branch.cycle")
			}
			seen[*leaf] = true
			msg, err := tx.Messages().Get(ctx, *leaf)
			if err != nil {
				return err
			}
			if msg.ConversationID != id {
				return apperr.New(apperr.CodeStorageUnavailable, "chat.branch.cross_conversation")
			}
			leaf = msg.ParentMessageID
			if msg.CompletionState != storage.CompletionComplete || (msg.Role != storage.RoleUser && msg.Role != storage.RoleAssistant) {
				continue
			}
			if text := previewExcerpt(msg.Parts); text != "" {
				preview.Excerpt = text
				break
			}
		}
		return nil
	})
	if err != nil {
		return ConversationPreview{}, err
	}
	return preview, nil
}

func previewExcerpt(parts []storage.MessagePart) string {
	const limit = 140
	var text strings.Builder
	n := 0
	for _, part := range parts {
		if part.Kind != storage.PartKindText {
			continue
		}
		for _, r := range part.Content {
			if n == 0 && unicode.IsSpace(r) {
				continue
			}
			if n == limit {
				return strings.TrimSpace(text.String()) + "…"
			}
			text.WriteRune(r)
			n++
		}
	}
	return strings.TrimSpace(text.String())
}
