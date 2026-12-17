package main

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

// SaveBotInput creates a named Bot when ID is omitted. A supplied ID must exist.
type SaveBotInput struct {
	ID              *string `json:"id,omitempty"`
	Specialty       string  `json:"specialty"`
	Name            string  `json:"name"`
	Instructions    string  `json:"instructions"`
	DefaultModelRef string  `json:"defaultModelRef"`
}

// SetBotScopedWebPermissionInput toggles one interactive web capability for a specific Bot.
type SetBotScopedWebPermissionInput struct {
	BotID      string `json:"botId"`
	Capability string `json:"capability"`
	Enabled    bool   `json:"enabled"`
}

// AddMemoryInput adds one explicit memory note strictly scoped to one Bot.
type AddMemoryInput struct {
	ReplacesID string `json:"replacesId,omitempty"`
	BotID      string `json:"botId"`
	Content    string `json:"content"`
}

// Bots exposes multi-Bot management and isolated per-Bot permissions over MyGo.
type Bots struct {
	runs      *agent.Manager
	store     storage.Store
	evaluator *permissions.Evaluator
	initErr   error
}

func (b *Bots) ready() (storage.Store, *permissions.Evaluator, error) {
	if b == nil || b.store == nil || b.evaluator == nil {
		if b != nil && b.initErr != nil {
			return nil, nil, b.initErr
		}
		return nil, nil, apperr.New(apperr.CodeStorageUnavailable, "storage.not_initialized")
	}
	return b.store, b.evaluator, nil
}

func botView(ctx context.Context, bots storage.BotRepository, id string) (storage.BotView, error) {
	if id == "" {
		return storage.BotView{}, apperr.New(apperr.CodeStorageUnavailable, "bot.not_found")
	}
	views, err := bots.ListViews(ctx, id)
	if err != nil {
		return storage.BotView{}, err
	}
	if len(views) != 1 {
		return storage.BotView{}, apperr.New(apperr.CodeStorageUnavailable, "bot.not_found")
	}
	return views[0], nil
}

// ListBots returns profiles, partner IDs and independent web grants from one snapshot.
func (b *Bots) ListBots() ([]storage.BotView, error) {
	store, _, err := b.ready()
	if err != nil {
		return nil, err
	}
	return store.Bots().ListViews(context.Background(), "")
}

func botSpecialty(text string) (string, error) {
	text = strings.TrimSpace(text)
	if !utf8.ValidString(text) || utf8.RuneCountInString(text) > 160 || strings.ContainsAny(text, "\x00\n\r") {
		return "", apperr.New(apperr.CodeUnsupportedCapability, "bot.invalid_specialty")
	}
	return text, nil
}

// SaveBot shares profile validation. Only the store can advance an existing Bot's revision.
func (b *Bots) SaveBot(in SaveBotInput) (storage.BotView, error) {
	store, _, err := b.ready()
	if err != nil {
		return storage.BotView{}, err
	}
	name := strings.TrimSpace(in.Name)
	specialty, err := botSpecialty(in.Specialty)
	if err != nil {
		return storage.BotView{}, err
	}
	if name == "" || len(name) > 80 {
		return storage.BotView{}, apperr.New(apperr.CodeUnsupportedCapability, "bot.invalid_name")
	}
	bot := storage.Bot{
		Name:            name,
		Specialty:       specialty,
		Instructions:    strings.TrimSpace(in.Instructions),
		DefaultModelRef: strings.TrimSpace(in.DefaultModelRef),
	}
	if in.ID == nil {
		bot.ID = "bot_" + uuid.NewString()
	} else {
		bot.ID = strings.TrimSpace(*in.ID)
		if bot.ID == "" {
			return storage.BotView{}, apperr.New(apperr.CodeStorageUnavailable, "bot.not_found")
		}
	}

	// Return exactly the committed revision, including grants added by the insert trigger.
	var view storage.BotView
	err = store.WithinTx(context.Background(), func(ctx context.Context, tx storage.Tx) error {
		bots := tx.Bots()
		var err error
		if in.ID == nil {
			err = bots.Create(ctx, bot)
		} else {
			_, err = bots.Update(ctx, bot)
		}
		if err != nil {
			return err
		}
		view, err = botView(ctx, bots, bot.ID)
		return err
	})
	if errors.Is(err, sql.ErrNoRows) {
		return storage.BotView{}, apperr.New(apperr.CodeStorageUnavailable, "bot.not_found")
	}
	if err != nil {
		return storage.BotView{}, err
	}
	return view, nil
}

// DeleteBot removes a named Bot when it is not default and owns no conversations.
func (b *Bots) DeleteBot(botID string) error {
	store, _, err := b.ready()
	if err != nil {
		return err
	}
	id := strings.TrimSpace(botID)
	if id == "" {
		return apperr.New(apperr.CodeStorageUnavailable, "bot.not_found")
	}
	err = store.Bots().Delete(context.Background(), id)
	if errors.Is(err, sql.ErrNoRows) {
		return apperr.New(apperr.CodeStorageUnavailable, "bot.not_found")
	}
	return err
}

// SetBotWebPermission toggles one interactive web capability strictly for the specified Bot.
func (b *Bots) SetBotWebPermission(in SetBotScopedWebPermissionInput) (storage.BotView, error) {
	return b.setBotWebPermissionForTrigger(in, storage.TriggerInteractive)
}

// SetBotScheduledWebPermission toggles one scheduled web capability independently of interactive chat.
func (b *Bots) SetBotScheduledWebPermission(in SetBotScopedWebPermissionInput) (storage.BotView, error) {
	return b.setBotWebPermissionForTrigger(in, storage.TriggerScheduled)
}

func (b *Bots) setBotWebPermissionForTrigger(in SetBotScopedWebPermissionInput, trigger storage.RunTrigger) (storage.BotView, error) {
	store, eval, err := b.ready()
	if err != nil {
		return storage.BotView{}, err
	}
	botID := strings.TrimSpace(in.BotID)
	if botID == "" {
		return storage.BotView{}, apperr.New(apperr.CodeStorageUnavailable, "bot.not_found")
	}
	var cap tools.Capability
	switch strings.TrimSpace(in.Capability) {
	case string(tools.CapWebSearch):
		cap = tools.CapWebSearch
	case string(tools.CapFetchContent):
		cap = tools.CapFetchContent
	default:
		return storage.BotView{}, apperr.New(apperr.CodeUnsupportedCapability, "permissions.unsupported_capability")
	}

	ctx := context.Background()
	bot, err := botView(ctx, store.Bots(), botID)
	if err != nil {
		return storage.BotView{}, err
	}
	if in.Enabled {
		search, fetch := bot.WebSearch, bot.FetchContent
		if trigger == storage.TriggerScheduled {
			search, fetch = bot.ScheduledWebSearch, bot.ScheduledFetchContent
		}
		if (cap == tools.CapWebSearch && search) || (cap == tools.CapFetchContent && fetch) {
			return bot, nil
		}
		err = eval.ResolveApproval(ctx, permissions.ResolveInput{
			BotID: bot.ID, Trigger: trigger, Capabilities: []tools.Capability{cap}, Choice: permissions.ChoiceAllowBot,
		})
	} else {
		err = eval.RevokeBotCapability(ctx, bot.ID, trigger, cap)
	}
	if err != nil {
		return storage.BotView{}, err
	}
	return botView(ctx, store.Bots(), bot.ID)
}

// ListMemories returns explicit remembered notes strictly scoped to botID.
func (b *Bots) ListMemories(botID string) ([]storage.BotMemory, error) {
	store, _, err := b.ready()
	if err != nil {
		return nil, err
	}
	id := strings.TrimSpace(botID)
	if id == "" {
		return []storage.BotMemory{}, nil
	}
	return store.Memories().ListByBot(context.Background(), id)
}

// AddMemory saves one explicit memory note strictly for botID.
func (b *Bots) AddMemory(in AddMemoryInput) (storage.BotMemory, error) {
	store, _, err := b.ready()
	if err != nil {
		return storage.BotMemory{}, err
	}
	botID := strings.TrimSpace(in.BotID)
	content := strings.TrimSpace(in.Content)
	if botID == "" || content == "" || len(content) > 2000 {
		return storage.BotMemory{}, apperr.New(apperr.CodeUnsupportedCapability, "memory.invalid_input")
	}
	ctx := context.Background()
	if _, err := store.Bots().Get(ctx, botID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return storage.BotMemory{}, apperr.New(apperr.CodeStorageUnavailable, "bot.not_found")
		}
		return storage.BotMemory{}, err
	}
	now := time.Now().UTC()
	mem := storage.BotMemory{
		ID:        "mem_" + uuid.NewString(),
		BotID:     botID,
		Content:   content,
		CreatedAt: now,
		UpdatedAt: now,
	}
	mem.ReplacesID = strings.TrimSpace(in.ReplacesID)
	if err := store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		return agent.StoreMemory(ctx, tx, mem)
	}); err != nil {
		return storage.BotMemory{}, err
	}
	return mem, nil
}

// DeleteMemory deletes one remembered note belonging to botID.
func (b *Bots) DeleteMemory(botID string, memoryID string) error {
	store, _, err := b.ready()
	if err != nil {
		return err
	}
	err = store.Memories().Delete(context.Background(), strings.TrimSpace(botID), strings.TrimSpace(memoryID))
	if errors.Is(err, sql.ErrNoRows) {
		return apperr.New(apperr.CodeStorageUnavailable, "memory.not_found")
	}
	return err
}

// SetPartnership enables discovery in both directions. It never grants a dispatch.
func (b *Bots) SetPartnership(bot, partner string, enabled bool) ([]storage.BotView, error) {
	store, _, err := b.ready()
	if err != nil {
		return nil, err
	}
	if err := store.Bots().SetPartnership(context.Background(), strings.TrimSpace(bot), strings.TrimSpace(partner), enabled); err != nil {
		return nil, err
	}
	return b.ListBots()
}

type DelegationView struct {
	Task           string `json:"task"`
	ConversationID string `json:"conversationId"`
	Status         string `json:"status"`
}

// GetDelegation returns the proposed text only during approval. After dispatch
// the receiving conversation owns the task, transcript and any further approvals.
func (b *Bots) GetDelegation(run, call string) (DelegationView, error) {
	store, _, err := b.ready()
	if err != nil {
		return DelegationView{}, err
	}
	if b.runs != nil {
		if task := b.runs.PendingDelegation(run, call); task != "" {
			return DelegationView{Task: task, Status: "pending"}, nil
		}
	}
	link, err := store.Bots().Delegation(context.Background(), run, call)
	if err != nil {
		return DelegationView{}, err
	}
	return DelegationView{ConversationID: link.ConversationID, Status: string(link.Status)}, nil
}
