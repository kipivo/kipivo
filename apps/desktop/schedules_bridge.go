package main

import (
	"context"
	"database/sql"
	"errors"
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
)

// CreateScheduleInput defines parameters for a local recurring desktop task.
type CreateScheduleInput struct {
	BotID        string `json:"botId,omitempty"`
	Name         string `json:"name"`
	CronExpr     string `json:"cronExpr"`
	Timezone     string `json:"timezone,omitempty"`
	Prompt       string `json:"prompt"`
	ProviderID   string `json:"providerId,omitempty"`
	ModelID      string `json:"modelId,omitempty"`
	MissedPolicy string `json:"missedPolicy,omitempty"`
}

// Schedules exposes in-process local automation management over MyGo.
type Schedules struct {
	headless      bool
	notifications atomic.Bool
	focusMu       sync.Mutex
	focusID       string
	store         storage.Store
	service       *scheduler.Service
	initErr       error
}

func (s *Schedules) ready() (storage.Store, *scheduler.Service, error) {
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

// Overview reads the schedule panel in one call, regardless of the number of schedules.
func (s *Schedules) Overview(expanded []string, focus string) (ScheduleOverview, error) {
	store, _, err := s.ready()
	if err != nil {
		return ScheduleOverview{}, err
	}
	var overview ScheduleOverview
	err = store.WithinTx(context.Background(), func(ctx context.Context, tx storage.Tx) error {
		items, err := tx.Schedules().ListSummaries(ctx, expanded, strings.TrimSpace(focus))
		if err != nil {
			return err
		}
		overview = ScheduleOverview{Items: items, Notifications: s.notifications.Load()}
		return nil
	})
	return overview, err
}

// CreateSchedule validates a 5-field cron expression + timezone and creates a local schedule.
func (s *Schedules) CreateSchedule(in CreateScheduleInput) (storage.Schedule, error) {
	store, _, err := s.ready()
	if err != nil {
		return storage.Schedule{}, err
	}
	name := strings.TrimSpace(in.Name)
	prompt := strings.TrimSpace(in.Prompt)
	cronExpr := strings.TrimSpace(in.CronExpr)
	if name == "" || prompt == "" || cronExpr == "" {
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

	ctx := context.Background()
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

// SetScheduleEnabled pauses or resumes a local schedule, recomputing nextRunAt when resumed.
func (s *Schedules) SetScheduleEnabled(scheduleID string, enabled bool) (storage.Schedule, error) {
	store, _, err := s.ready()
	if err != nil {
		return storage.Schedule{}, err
	}
	ctx := context.Background()
	sched, err := store.Schedules().Get(ctx, strings.TrimSpace(scheduleID))
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return storage.Schedule{}, apperr.New(apperr.CodeStorageUnavailable, "schedule.not_found")
		}
		return storage.Schedule{}, err
	}
	nextRun := sched.NextRunAt
	if enabled {
		if spec, err := scheduler.ParseCron(sched.CronExpr); err == nil {
			loc, locErr := time.LoadLocation(sched.Timezone)
			if locErr != nil {
				loc = time.UTC
			}
			if computed, err := spec.NextAfter(time.Now().UTC(), loc); err == nil {
				nextRun = computed
			}
		}
	}
	return store.Schedules().SetEnabled(ctx, sched.ID, enabled, nextRun)
}

// DeleteSchedule deletes a local schedule and its occurrence history.
func (s *Schedules) DeleteSchedule(scheduleID string) error {
	store, _, err := s.ready()
	if err != nil {
		return err
	}
	err = store.Schedules().Delete(context.Background(), strings.TrimSpace(scheduleID))
	if errors.Is(err, sql.ErrNoRows) {
		return apperr.New(apperr.CodeStorageUnavailable, "schedule.not_found")
	}
	return err
}

// CancelOccurrenceRun cancels an active scheduled run and updates its occurrence status.
func (s *Schedules) CancelOccurrenceRun(occurrenceID string, runID string) error {
	_, svc, err := s.ready()
	if err != nil {
		return err
	}
	if err := svc.CancelOccurrenceRun(context.Background(), strings.TrimSpace(occurrenceID), strings.TrimSpace(runID)); err != nil {
		return err
	}
	_ = ScheduleChangedEvent.Broadcast(strings.TrimSpace(occurrenceID))
	return nil
}

func (s *Schedules) RetryOccurrence(scheduleID, occurrenceID string) error {
	_, svc, err := s.ready()
	if err != nil {
		return err
	}
	if err := svc.Retry(context.Background(), scheduleID, occurrenceID); err != nil {
		return err
	}
	_ = ScheduleChangedEvent.Broadcast(strings.TrimSpace(occurrenceID))
	return nil
}

func (s *Schedules) RunNow(scheduleID string) error {
	_, svc, err := s.ready()
	if err != nil {
		return err
	}
	if err := svc.RunNow(context.Background(), scheduleID); err != nil {
		return err
	}
	_ = ScheduleChangedEvent.Broadcast(strings.TrimSpace(scheduleID))
	return nil
}

var ScheduleFocusEvent = mygo.NewEvent[string]("schedule:focus")
var ScheduleChangedEvent = mygo.NewEvent[string]("schedule:changed")

func (s *Schedules) SetNotifications(enabled bool) bool {
	supported := enabled && (s.headless || mygo.NotificationsSupported())
	if db, ok := s.store.(interface {
		SaveNotifications(context.Context, bool) error
	}); ok {
		if db.SaveNotifications(context.Background(), supported) != nil {
			return s.notifications.Load()
		}
	}
	s.notifications.Store(supported)
	return supported
}
func (s *Schedules) notify(id string) {
	_ = ScheduleChangedEvent.Broadcast(id)
	if s.notifications.Load() {
		showResult(id)
	}
}
func showResult(id string) {
	if mygo.NotificationsSupported() {
		n := mygo.NewNotification(mygo.NotificationOptions{ID: id, Title: "Kipivo", Body: "定时任务已结束，点击查看执行记录。"})
		_ = n.Show()
	}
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
