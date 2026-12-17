package main

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
	"github.com/google/uuid"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/scheduler"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

// CreateScheduleInput defines parameters for a local recurring desktop task.
type CreateScheduleInput struct {
	Unknown      map[string]json.RawMessage `json:",embed"`
	BotID        string                     `json:"botId,omitempty"`
	Name         string                     `json:"name"`
	CronExpr     string                     `json:"cronExpr"`
	Timezone     string                     `json:"timezone,omitempty"`
	Prompt       string                     `json:"prompt"`
	ProviderID   string                     `json:"providerId,omitempty"`
	ModelID      string                     `json:"modelId,omitempty"`
	MissedPolicy string                     `json:"missedPolicy,omitempty"`
}

// Schedules exposes in-process local automation management over MyGo.
type Schedules struct {
	headless       bool
	publish        func(id string, finished bool)
	notificationMu sync.Mutex
	notifications  atomic.Bool
	focusMu        sync.Mutex
	focusID        string
	store          *sqlite.Store
	service        *scheduler.Service
	initErr        error
}

func (s *Schedules) ready() (*sqlite.Store, *scheduler.Service, error) {
	if s == nil || s.store == nil || s.service == nil {
		if s != nil && s.initErr != nil {
			return nil, nil, s.initErr
		}
		return nil, nil, apperr.New(apperr.CodeStorageUnavailable, "storage.not_initialized")
	}
	return s.store, s.service, nil
}

type ScheduleOverview struct {
	Items         []storage.ScheduleSummary `json:"items"`
	Notifications bool                      `json:"notifications"`
}

// overview reads the schedule panel in one call, regardless of the number of schedules.
func (s *Schedules) overview(ctx context.Context, expanded []string, focus string) (ScheduleOverview, error) {
	store, _, err := s.ready()
	if err != nil {
		return ScheduleOverview{}, err
	}
	var overview ScheduleOverview
	err = store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		items, err := tx.Schedules().ListSummaries(ctx, expanded, strings.TrimSpace(focus))
		if err != nil {
			return err
		}
		overview = ScheduleOverview{Items: items, Notifications: s.notifications.Load()}
		return nil
	})
	return overview, err
}

// createCron validates a 5-field cron expression + timezone and creates a local schedule.
func (s *Schedules) createCron(ctx context.Context, in CreateScheduleInput) (storage.Schedule, error) {
	store, _, err := s.ready()
	if err != nil {
		return storage.Schedule{}, err
	}
	name := strings.TrimSpace(in.Name)
	prompt := strings.TrimSpace(in.Prompt)
	cronExpr := strings.TrimSpace(in.CronExpr)
	if len(in.Unknown) != 0 || name == "" || len(name) > 256 || prompt == "" || len(prompt) > 65536 || cronExpr == "" || len(cronExpr) > 256 || len(in.Timezone) > 100 || in.MissedPolicy != "" && in.MissedPolicy != "skip" && in.MissedPolicy != "run_once" {
		return storage.Schedule{}, apperr.New(apperr.CodeUnsupportedCapability, "schedule.invalid_input")
	}
	cronSpec, err := scheduler.ParseCron(cronExpr)
	if err != nil {
		return storage.Schedule{}, err
	}
	tz := strings.TrimSpace(in.Timezone)
	if tz == "" {
		tz = time.Local.String()
		if tz == "" || tz == "Local" {
			tz = "UTC"
		}
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		return storage.Schedule{}, apperr.New(apperr.CodeUnsupportedCapability, "schedule.invalid_timezone")
	}

	botID := strings.TrimSpace(in.BotID)
	if botID == "" {
		bot, err := store.Bots().EnsureDefault(ctx)
		if err != nil {
			return storage.Schedule{}, err
		}
		botID = bot.ID
	} else if _, err := store.Bots().Get(ctx, botID); err != nil {
		return storage.Schedule{}, apperr.New(apperr.CodeStorageUnavailable, "bot.not_found")
	}

	providerID := strings.TrimSpace(in.ProviderID)
	modelID := strings.TrimSpace(in.ModelID)
	if providerID == "" {
		providerID = provider.FixtureProviderID
		modelID = provider.FixtureModelID
	}
	if modelID == "" {
		modelID = provider.FixtureModelID
	}

	policy := storage.MissedSkip
	if strings.TrimSpace(in.MissedPolicy) == string(storage.MissedRunOnce) {
		policy = storage.MissedRunOnce
	}

	now := time.Now().UTC()
	nextRun, err := cronSpec.NextAfter(now, loc)
	if err != nil {
		return storage.Schedule{}, err
	}

	sched := storage.Schedule{
		State: storage.ScheduleActive, Revision: 1, Action: storage.ActionLegacy, Rule: storage.ScheduleRule{Kind: scheduler.Cron},
		ID:           "sched_" + uuid.NewString(),
		BotID:        botID,
		Name:         name,
		CronExpr:     cronExpr,
		Timezone:     tz,
		Prompt:       prompt,
		ProviderID:   providerID,
		ModelID:      modelID,
		MissedPolicy: policy,
		Enabled:      true,
		NextRunAt:    nextRun,
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	if err := store.Schedules().Create(ctx, sched); err != nil {
		return storage.Schedule{}, err
	}
	return sched, nil
}

var ScheduleFocusEvent = mygo.NewEvent[string]("schedule:focus")
var ScheduleChangedEvent = mygo.NewEvent[string]("schedule:changed")

func (s *Schedules) setNotifications(ctx context.Context, enabled bool) (bool, error) {
	supported := enabled && (s.headless || mygo.NotificationsSupported())
	// Publish concurrent preference changes in the same order as their writes.
	s.notificationMu.Lock()
	defer s.notificationMu.Unlock()
	if err := s.store.SaveNotifications(ctx, supported); err != nil {
		return false, err
	}
	s.notifications.Store(supported)
	return supported, nil
}
func showResult(ctx context.Context, id string) {
	// Delivery can wait for OS authorization. A retiring workspace must
	// be able to cancel that wait without blocking the UI thread.
	n := mygo.NewNotification(mygo.NotificationOptions{ID: id, Title: "Kipivo", Body: "定时任务已结束，点击查看执行记录。"})
	_ = n.ShowContext(ctx)
}

func (s *Schedules) selectOccurrence(id string) {
	s.focusMu.Lock()
	s.focusID = id
	s.focusMu.Unlock()
	_ = ScheduleFocusEvent.Broadcast(id)
}
func (s *Schedules) TakeFocus() string {
	s.focusMu.Lock()
	defer s.focusMu.Unlock()
	id := s.focusID
	s.focusID = ""
	return id
}
