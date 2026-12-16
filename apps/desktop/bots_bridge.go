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

// BotView combines a Bot profile with its independent interactive and scheduled web grants.
type BotView struct {
	Specialty             string    `json:"specialty"`
	PartnerIDs            []string  `json:"partnerIds"`
	ID                    string    `json:"id"`
	Revision              int64     `json:"revision"`
	Name                  string    `json:"name"`
	Instructions          string    `json:"instructions"`
	DefaultModelRef       string    `json:"defaultModelRef"`
	IsDefault             bool      `json:"isDefault"`
	WebSearch             bool      `json:"webSearch"`
	FetchContent          bool      `json:"fetchContent"`
	ScheduledWebSearch    bool      `json:"scheduledWebSearch"`
	ScheduledFetchContent bool      `json:"scheduledFetchContent"`
	CreatedAt             time.Time `json:"createdAt"`
	UpdatedAt             time.Time `json:"updatedAt"`
}

// CreateBotInput defines parameters for creating a named Bot workspace.
type CreateBotInput struct {
	Specialty       string `json:"specialty"`
	Name            string `json:"name"`
	Instructions    string `json:"instructions"`
	DefaultModelRef string `json:"defaultModelRef"`
}

// UpdateBotInput defines parameters for editing a Bot's versioned instructions or defaults.
type UpdateBotInput struct {
	Specialty       string `json:"specialty"`
	ID              string `json:"id"`
	Name            string `json:"name"`
	Instructions    string `json:"instructions"`
	DefaultModelRef string `json:"defaultModelRef"`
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
	grants    permissions.GrantStore
	evaluator *permissions.Evaluator
	initErr   error
}

func (b *Bots) ready() (storage.Store, permissions.GrantStore, *permissions.Evaluator, error) {
	if b == nil || b.store == nil || b.grants == nil || b.evaluator == nil {
		if b != nil && b.initErr != nil {
			return nil, nil, nil, b.initErr
		}
		return nil, nil, nil, apperr.New(apperr.CodeStorageUnavailable, "storage.not_initialized")
	}
	return b.store, b.grants, b.evaluator, nil
}

func (b *Bots) toView(ctx context.Context, grants permissions.GrantStore, bot storage.Bot) (BotView, error) {
	webSearch, err := hasActiveBotGrantForTrigger(ctx, grants, bot.ID, storage.TriggerInteractive, tools.CapWebSearch)
	if err != nil {
		return BotView{}, err
	}
	fetchContent, err := hasActiveBotGrantForTrigger(ctx, grants, bot.ID, storage.TriggerInteractive, tools.CapFetchContent)
	if err != nil {
		return BotView{}, err
	}
	schedSearch, err := hasActiveBotGrantForTrigger(ctx, grants, bot.ID, storage.TriggerScheduled, tools.CapWebSearch)
	if err != nil {
		return BotView{}, err
	}
	schedFetch, err := hasActiveBotGrantForTrigger(ctx, grants, bot.ID, storage.TriggerScheduled, tools.CapFetchContent)
	if err != nil {
		return BotView{}, err
	}
	peers, err := b.store.Bots().Partners(ctx, bot.ID)
	if err != nil {
		return BotView{}, err
	}
	ids := make([]string, 0, len(peers))
	for _, peer := range peers {
		ids = append(ids, peer.ID)
	}
	return BotView{
		Specialty:             bot.Specialty,
		PartnerIDs:            ids,
		ID:                    bot.ID,
		Revision:              bot.Revision,
		Name:                  bot.Name,
		Instructions:          bot.Instructions,
		DefaultModelRef:       bot.DefaultModelRef,
		IsDefault:             bot.IsDefault,
		WebSearch:             webSearch,
		FetchContent:          fetchContent,
		ScheduledWebSearch:    schedSearch,
		ScheduledFetchContent: schedFetch,
		CreatedAt:             bot.CreatedAt,
		UpdatedAt:             bot.UpdatedAt,
	}, nil
}

// ListBots returns the default Bot and all named Bots along with their isolated web grant states.
func (b *Bots) ListBots() ([]BotView, error) {
	store, grants, _, err := b.ready()
	if err != nil {
		return nil, err
	}
	ctx := context.Background()
	if _, err := store.Bots().EnsureDefault(ctx); err != nil {
		return nil, err
	}
	list, err := store.Bots().List(ctx)
	if err != nil {
		return nil, err
	}
	views := make([]BotView, 0, len(list))
	for _, bot := range list {
		v, err := b.toView(ctx, grants, bot)
		if err != nil {
			return nil, err
		}
		views = append(views, v)
	}
	return views, nil
}

func botSpecialty(text string) (string, error) {
	text = strings.TrimSpace(text)
	if !utf8.ValidString(text) || utf8.RuneCountInString(text) > 160 || strings.ContainsAny(text, "\x00\n\r") {
		return "", apperr.New(apperr.CodeUnsupportedCapability, "bot.invalid_specialty")
	}
	return text, nil
}

// CreateBot creates a new named Bot with its own defaults and no collaboration partners.
func (b *Bots) CreateBot(in CreateBotInput) (BotView, error) {
	store, grants, _, err := b.ready()
	if err != nil {
		return BotView{}, err
	}
	name := strings.TrimSpace(in.Name)
	specialty, err := botSpecialty(in.Specialty)
	if err != nil {
		return BotView{}, err
	}
	if name == "" || len(name) > 80 {
		return BotView{}, apperr.New(apperr.CodeUnsupportedCapability, "bot.invalid_name")
	}
	now := time.Now().UTC()
	bot := storage.Bot{
		ID:              "bot_" + uuid.NewString(),
		Revision:        1,
		Name:            name,
		Specialty:       specialty,
		Instructions:    strings.TrimSpace(in.Instructions),
		DefaultModelRef: strings.TrimSpace(in.DefaultModelRef),
		IsDefault:       false,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	ctx := context.Background()
	if err := store.Bots().Create(ctx, bot); err != nil {
		return BotView{}, err
	}
	return b.toView(ctx, grants, bot)
}

// UpdateBot updates a Bot's name, instructions, or default model ref and increments its revision.
func (b *Bots) UpdateBot(in UpdateBotInput) (BotView, error) {
	store, grants, _, err := b.ready()
	if err != nil {
		return BotView{}, err
	}
	id := strings.TrimSpace(in.ID)
	name := strings.TrimSpace(in.Name)
	specialty, err := botSpecialty(in.Specialty)
	if err != nil {
		return BotView{}, err
	}
	if id == "" || name == "" || len(name) > 80 {
		return BotView{}, apperr.New(apperr.CodeUnsupportedCapability, "bot.invalid_name")
	}
	ctx := context.Background()
	updated, err := store.Bots().Update(ctx, storage.Bot{
		ID:              id,
		Name:            name,
		Specialty:       specialty,
		Instructions:    strings.TrimSpace(in.Instructions),
		DefaultModelRef: strings.TrimSpace(in.DefaultModelRef),
	})
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return BotView{}, apperr.New(apperr.CodeStorageUnavailable, "bot.not_found")
		}
		return BotView{}, err
	}
	return b.toView(ctx, grants, updated)
}

// DeleteBot removes a named Bot when it is not default and owns no conversations.
func (b *Bots) DeleteBot(botID string) error {
	store, _, _, err := b.ready()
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
func (b *Bots) SetBotWebPermission(in SetBotScopedWebPermissionInput) (BotView, error) {
	return b.setBotWebPermissionForTrigger(in, storage.TriggerInteractive)
}

// SetBotScheduledWebPermission toggles one scheduled web capability independently of interactive chat.
func (b *Bots) SetBotScheduledWebPermission(in SetBotScopedWebPermissionInput) (BotView, error) {
	return b.setBotWebPermissionForTrigger(in, storage.TriggerScheduled)
}

func (b *Bots) setBotWebPermissionForTrigger(in SetBotScopedWebPermissionInput, trigger storage.RunTrigger) (BotView, error) {
	store, grants, eval, err := b.ready()
	if err != nil {
		return BotView{}, err
	}
	botID := strings.TrimSpace(in.BotID)
	if botID == "" {
		return BotView{}, apperr.New(apperr.CodeStorageUnavailable, "bot.not_found")
	}
	var cap tools.Capability
	switch strings.TrimSpace(in.Capability) {
	case string(tools.CapWebSearch):
		cap = tools.CapWebSearch
	case string(tools.CapFetchContent):
		cap = tools.CapFetchContent
	default:
		return BotView{}, apperr.New(apperr.CodeUnsupportedCapability, "permissions.unsupported_capability")
	}

	ctx := context.Background()
	bot, err := store.Bots().Get(ctx, botID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return BotView{}, apperr.New(apperr.CodeStorageUnavailable, "bot.not_found")
		}
		return BotView{}, err
	}

	if in.Enabled {
		active, err := hasActiveBotGrantForTrigger(ctx, grants, bot.ID, trigger, cap)
		if err != nil {
			return BotView{}, err
		}
		if !active {
			if err := eval.ResolveApproval(ctx, permissions.ResolveInput{
				BotID:        bot.ID,
				Trigger:      trigger,
				Capabilities: []tools.Capability{cap},
				Choice:       permissions.ChoiceAllowBot,
			}); err != nil {
				return BotView{}, err
			}
		}
	} else {
		if err := eval.RevokeBotCapability(ctx, bot.ID, trigger, cap); err != nil {
			return BotView{}, err
		}
	}
	return b.toView(ctx, grants, bot)
}

// ListMemories returns explicit remembered notes strictly scoped to botID.
func (b *Bots) ListMemories(botID string) ([]storage.BotMemory, error) {
	store, _, _, err := b.ready()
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
	store, _, _, err := b.ready()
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
	store, _, _, err := b.ready()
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
func (b *Bots) SetPartnership(bot, partner string, enabled bool) ([]BotView, error) {
	store, _, _, err := b.ready()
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
	store, _, _, err := b.ready()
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
