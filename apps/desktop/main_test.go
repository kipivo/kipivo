package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
	"kipivo.local/kipivo/internal/workspace"
)

func TestDesktopStorageMatchesBundle(t *testing.T) {
	raw, err := os.ReadFile("mygo.json")
	if err != nil {
		t.Fatal(err)
	}
	var config struct {
		Identifier string `json:"identifier"`
	}
	if err := json.Unmarshal(raw, &config); err != nil {
		t.Fatal(err)
	}
	if config.Identifier != storage.DesktopIdentifier {
		t.Fatal("bundle and Keychain service prefix differ")
	}
	home := t.TempDir()
	for _, key := range []string{"HOME", "XDG_CONFIG_HOME", "AppData"} {
		t.Setenv(key, home)
	}
	base, err := os.UserConfigDir()
	if err != nil {
		t.Fatal(err)
	}
	if dir, err := storage.ResolveDataDir(); err != nil || dir != filepath.Join(base, config.Identifier) {
		t.Fatalf("unexpected desktop data directory %q: %v", dir, err)
	}
}

func TestDesktopInfo(t *testing.T) {
	mygo.App.SetVersion("1.2.3")
	t.Cleanup(func() { mygo.App.SetVersion("") })
	got := (Desktop{}).Info()
	if got.Version != "1.2.3" || got.Platform != runtime.GOOS || got.Arch != runtime.GOARCH || got.GoVersion != runtime.Version() {
		t.Fatalf("unexpected desktop metadata: %+v", got)
	}
}

func TestDesktopNativeThemePersistence(t *testing.T) {
	dir := t.TempDir()
	if got := loadNativeTheme(dir); got != mygo.ThemeSystem {
		t.Fatalf("expected default system theme, got %q", got)
	}

	var applied []mygo.ThemeSource
	d := Desktop{
		dataDir: dir,
		applyTheme: func(src mygo.ThemeSource) {
			applied = append(applied, src)
		},
	}

	got, err := d.SetTheme("dark")
	if err != nil || got != "dark" {
		t.Fatalf("SetTheme(dark) failed: got=%q err=%v", got, err)
	}
	if loadNativeTheme(dir) != mygo.ThemeDark {
		t.Fatalf("expected persisted dark theme, got %q", loadNativeTheme(dir))
	}

	got, err = d.SetTheme("invalid-value")
	if err != nil || got != "system" {
		t.Fatalf("SetTheme(invalid) should normalize to system, got=%q err=%v", got, err)
	}
	if len(applied) != 2 || applied[0] != mygo.ThemeDark || applied[1] != mygo.ThemeSystem {
		t.Fatalf("unexpected applied themes: %+v", applied)
	}
}

func TestChatBridgeLifecycle(t *testing.T) {
	ctx := context.Background()
	unready := &Chat{initErr: apperr.New(apperr.CodeStorageUnavailable, "storage.writer_locked")}
	if _, err := unready.Query(t.Context(), ChatQuery{List: &chat.ListInput{}}); err == nil {
		t.Fatal("expected init error from unready bridge")
	}

	store, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer store.Close()

	bridge := &Chat{service: chat.NewService(store), store: store, runs: agent.NewManager(store)}
	result, err := bridge.Invoke(t.Context(), ChatCommand{Create: &chat.CreateInput{Title: "Bridge chat"}})
	if err != nil || result.Create == nil || result.Create.Composer == nil {
		t.Fatal("missing new conversation", err)
	}
	created := result.Create.Conversation
	listed, err := bridge.Query(t.Context(), ChatQuery{List: &chat.ListInput{Limit: 10}})
	if err != nil || listed.List == nil || len(listed.List.Items) != 1 || listed.List.Items[0].ID != created.ID {
		t.Fatal("unexpected list", err)
	}
	ref := ConversationRef{ConversationID: created.ID}
	get := ChatQuery{Get: &ConversationLookup{ConversationRef: ref}}
	snap, err := bridge.Query(t.Context(), get)
	if err != nil || snap.Get == nil || snap.Get.Conversation.ID != created.ID || snap.Get.Composer != nil {
		t.Fatal("unexpected snapshot", err)
	}
	receipt, err := bridge.Query(t.Context(), ChatQuery{Receipt: &RunReceiptQuery{ConversationRef: ref, ClientRequestID: "unsubmitted"}})
	if err != nil || receipt.Receipt == nil || *receipt.Receipt != "" {
		t.Fatal("missing request should return an explicit empty receipt", err)
	}
	deleted, err := bridge.BulkDeleteConversations(chat.BulkDeleteConversationsInput{ConversationIDs: []string{created.ID}})
	if err != nil || len(deleted.DeletedIDs) != 1 || deleted.DeletedIDs[0] != created.ID || len(deleted.SkippedActiveIDs) != 0 {
		t.Fatalf("unexpected BulkDeleteConversations result: %+v (err=%v)", deleted, err)
	}
	_, err = bridge.Query(t.Context(), get)
	var appErr *apperr.Error
	if !errors.As(err, &appErr) || appErr.Code != apperr.CodeStorageUnavailable {
		t.Fatalf("expected STORAGE_UNAVAILABLE after delete, got %v", err)
	}
}

func TestProvidersBridgeSaveListAndDeleteWithMemoryCredentials(t *testing.T) {
	ctx := context.Background()
	store, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer store.Close()

	creds := provider.NewMemoryCredentialStore()
	runMgr := agent.NewManager(store, provider.NewFixtureAdapter(provider.FixtureProviderID))
	p := &Providers{store: store, creds: creds, runs: runMgr}

	// Reject insecure non-loopback HTTP endpoints.
	if _, err := p.SaveProvider(SaveProviderInput{
		DisplayName: "Bad",
		Endpoint:    "http://example.com/v1",
		APIKey:      "sk-test",
	}); err == nil {
		t.Fatal("expected insecure HTTP endpoint rejection")
	}

	saved, err := p.SaveProvider(SaveProviderInput{
		DisplayName: "OpenAI",
		Endpoint:    "https://api.openai.com/v1/",
		APIKey:      "sk-secret-value",
	})
	if err != nil || !saved.HasCredential || saved.Endpoint != "https://api.openai.com/v1" {
		t.Fatalf("unexpected saved provider: %+v (err=%v)", saved, err)
	}

	// Verify raw secret is stored only in CredentialStore, never in SQLite record.
	rec, err := store.Providers().Get(ctx, saved.ID)
	if err != nil || rec.CredentialRef == "sk-secret-value" {
		t.Fatalf("expected opaque credential ref in SQLite, got %+v (err=%v)", rec, err)
	}

	list, err := p.ListProviders()
	if err != nil || len(list) != 2 || !list[0].BuiltIn || list[1].ID != saved.ID {
		t.Fatalf("unexpected provider list: %+v (err=%v)", list, err)
	}

	if err := p.DeleteProvider(saved.ID); err != nil {
		t.Fatalf("DeleteProvider failed: %v", err)
	}
	if has, _ := creds.Has(ctx, rec.CredentialRef); has {
		t.Fatal("expected credential deleted from credential store")
	}
}

func TestPackagedAccountOrigin(t *testing.T) {
	original := packagedAccountURL
	t.Cleanup(func() { packagedAccountURL = original })
	t.Setenv("KIPIVO_ACCOUNT_URL", "")
	check := func(want string) {
		t.Helper()
		a := &Account{baseURL: accountServiceURL()}
		if got, err := a.serviceURL(); err != nil || got != want {
			t.Fatal("unexpected account service", err)
		}
	}
	packagedAccountURL = ""
	check("http://127.0.0.1:3001")
	packagedAccountURL = "https://api.example.invalid"
	check(packagedAccountURL)
	t.Setenv("KIPIVO_ACCOUNT_URL", "https://override.example.invalid/")
	check("https://override.example.invalid")
	t.Setenv("KIPIVO_ACCOUNT_URL", "http://public.example.invalid")
	if _, err := (&Account{baseURL: accountServiceURL()}).serviceURL(); err == nil {
		t.Fatal("insecure override accepted")
	}
}

func TestShouldAllowQuitConfirmsActiveWork(t *testing.T) {
	ctx := context.Background()
	store, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatalf("sqlite.Open: %v", err)
	}
	defer store.Close()

	var (
		prompted     int
		lastRuns     int
		lastScheds   int
		confirmReply bool
	)
	app := &desktopApp{
		account: &Account{host: &workspaceHost{workspaceMount: workspaceMount{runtime: &workspace.Runtime{Store: store}}}},
		confirmQuit: func(activeRuns, enabledSchedules int) bool {
			prompted++
			lastRuns = activeRuns
			lastScheds = enabledSchedules
			return confirmReply
		},
	}

	// Idle workspace quits immediately without prompting.
	if !app.shouldAllowQuit(false) || prompted != 0 {
		t.Fatalf("expected idle quit without prompt, prompted=%d", prompted)
	}

	// Seed one active run and one enabled schedule.
	svc := chat.NewService(store)
	conv, err := svc.CreateConversation(ctx, chat.CreateInput{Title: "Active"})
	if err != nil {
		t.Fatalf("CreateConversation: %v", err)
	}
	if err := store.Messages().Create(ctx, storage.Message{
		ID:              "msg_quit_1",
		ConversationID:  conv.ID,
		Role:            storage.RoleUser,
		Position:        1,
		CompletionState: storage.CompletionComplete,
		Parts:           []storage.MessagePart{{MessageID: "msg_quit_1", Ordinal: 0, Kind: storage.PartKindText, Content: "hi"}},
	}); err != nil {
		t.Fatalf("create message: %v", err)
	}
	if err := store.Runs().Create(ctx, storage.Run{
		ID:                 "run_quit_1",
		ConversationID:     conv.ID,
		InputMessageID:     "msg_quit_1",
		ClientRequestID:    "req_quit_1",
		RequestFingerprint: "fp",
		BotID:              conv.BotID,
		BotRevision:        1,
		Trigger:            storage.TriggerInteractive,
		ProviderID:         provider.FixtureProviderID,
		ModelID:            "demo",
		Status:             storage.RunStatusRunning,
	}); err != nil {
		t.Fatalf("create run: %v", err)
	}
	if err := store.Schedules().Create(ctx, storage.Schedule{
		ID:           "sched_quit_1",
		BotID:        conv.BotID,
		Name:         "Hourly",
		CronExpr:     "0 * * * *",
		Timezone:     "UTC",
		Prompt:       "ping",
		ProviderID:   provider.FixtureProviderID,
		ModelID:      "demo",
		MissedPolicy: storage.MissedSkip,
		Enabled:      true,
		NextRunAt:    time.Now().UTC().Add(time.Hour),
	}); err != nil {
		t.Fatalf("create schedule: %v", err)
	}

	// User cancels quit -> blocked.
	confirmReply = false
	if app.shouldAllowQuit(false) {
		t.Fatal("expected quit to be prevented when user cancels")
	}
	if prompted != 1 || lastRuns != 1 || lastScheds != 1 {
		t.Fatalf("unexpected prompt args: prompted=%d runs=%d scheds=%d", prompted, lastRuns, lastScheds)
	}

	// User confirms quit -> allowed.
	confirmReply = true
	if !app.shouldAllowQuit(false) || prompted != 2 {
		t.Fatalf("expected quit allowed after confirmation, prompted=%d", prompted)
	}

	// OS session ending (logout/shutdown) must never show a dialog.
	if !app.shouldAllowQuit(true) || prompted != 2 {
		t.Fatalf("expected SessionEnding quit without prompt, prompted=%d", prompted)
	}

	msg, detail := formatQuitPrompt(1, 2)
	if !strings.Contains(msg, "1 个正在进行的任务") || !strings.Contains(msg, "2 个已启用的定时任务") || !strings.Contains(detail, "关闭窗口") {
		t.Fatalf("unexpected quit prompt copy: %q / %q", msg, detail)
	}
}

func TestDesktopOpenAtLogin(t *testing.T) {
	enabled := false
	var failErr error
	d := Desktop{
		openAtLogin: func() bool { return enabled },
		setOpenAtLogin: func(v bool) error {
			if failErr != nil {
				return failErr
			}
			enabled = v
			return nil
		},
	}

	if d.OpenAtLogin() {
		t.Fatal("expected openAtLogin initially false")
	}
	got, err := d.SetOpenAtLogin(true)
	if err != nil || !got || !d.OpenAtLogin() {
		t.Fatalf("SetOpenAtLogin(true) = (%v, %v)", got, err)
	}
	failErr = errors.New("bundle required")
	got, err = d.SetOpenAtLogin(false)
	if err == nil || !got {
		t.Fatalf("expected error preserving current state, got (%v, %v)", got, err)
	}
}

func TestQuitConfirmationWhenWorkspaceBusy(t *testing.T) {
	ctx := t.Context()
	store, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if err := store.Schedules().Create(ctx, storage.Schedule{
		ID: "sched_busy", BotID: sqlite.DefaultBotID, Name: "Busy", CronExpr: "0 * * * *", Timezone: "UTC",
		ProviderID: provider.FixtureProviderID, ModelID: "demo", MissedPolicy: storage.MissedSkip,
		Enabled: true, NextRunAt: time.Now().UTC().Add(time.Hour),
	}); err != nil {
		t.Fatal(err)
	}
	prompts := 0
	app := desktopApp{account: &Account{host: &workspaceHost{workspaceMount: workspaceMount{runtime: &workspace.Runtime{Store: store}}}}, confirmQuit: func(runs, schedules int) bool {
		prompts++
		msg, _ := formatQuitPrompt(runs, schedules)
		if !strings.Contains(msg, "无法确认") {
			t.Errorf("misleading quit prompt: %s", msg)
		}
		return false
	}}
	// Hold the single database connection while requesting a normal quit.
	err = store.WithinTx(ctx, func(context.Context, storage.Tx) error {
		if app.shouldAllowQuit(false) || !app.shouldAllowQuit(true) {
			t.Error("unexpected quit decision")
		}
		return nil
	})
	if err != nil || prompts != 1 {
		t.Fatalf("prompts=%d, err=%v", prompts, err)
	}
	app.account.gate.Lock()
	defer app.account.gate.Unlock()
	if app.shouldAllowQuit(false) || prompts != 2 {
		t.Fatal("account transition skipped the prompt")
	}
}
