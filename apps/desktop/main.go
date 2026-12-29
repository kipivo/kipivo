package main

import (
	"context"
	"embed"
	"fmt"
	"io/fs"
	"os"
	"runtime"

	"kipivo/internal/agent"
	"kipivo/internal/desktop"
	"kipivo/internal/host"
	"kipivo/internal/i18n"
	"kipivo/internal/nativeui"
	"kipivo/internal/window"
)

const appName = "Kipivo"

// Desktop scripts link the package version. Direct Go builds are unversioned.
var appVersion = "0.0.0-dev"

var devPort string // Set at link time for one dev server, never supplied by the WebView.

//go:embed all:embed
var assets embed.FS

// Desktop is the complete WebView surface. No raw subprocess, filesystem,
// executable selection by path, or caller-supplied confirmation text.
type Desktop struct{ session *desktop.Session }

func (d *Desktop) Open(ctx context.Context) (host.State, error) { return d.session.Open(ctx) }
func (d *Desktop) ChooseProject(ctx context.Context, revision int, locale string, unsent bool) (host.State, error) {
	return d.session.ChooseWithDraft(ctx, revision, locale, unsent)
}
func (d *Desktop) SaveHistory(ctx context.Context, revision int, enabled bool, locale string) (host.State, error) {
	return d.session.SaveHistory(ctx, revision, enabled, locale)
}
func (d *Desktop) ReopenProject(ctx context.Context, revision int, id, locale string) (host.State, error) {
	return d.session.Reopen(ctx, revision, id, locale)
}
func (d *Desktop) ChangeChat(revision int, request host.ChatRequest) (host.State, error) {
	return d.session.Chat(revision, request)
}
func (d *Desktop) SetAccess(ctx context.Context, revision int, request host.Grant) (host.State, error) {
	return d.session.Grant(ctx, revision, request)
}
func (d *Desktop) Configure(ctx context.Context, revision int, provider host.ProviderInput) (host.State, error) {
	return d.session.Provider(ctx, revision, provider)
}
func (d *Desktop) TestProvider(ctx context.Context, revision int, provider host.ProviderInput) (host.ProviderProbeResult, error) {
	return d.session.TestProvider(ctx, revision, provider)
}
func (d *Desktop) LocalTools(revision int) ([]host.LocalTool, error) {
	return d.session.LocalTools(revision)
}
func (d *Desktop) MCP(ctx context.Context, revision int, input host.MCPServerInput) ([]host.MCPServerInfo, error) {
	return d.session.MCP(ctx, revision, input)
}
func (d *Desktop) Bots(ctx context.Context, revision int, input host.BotInput) ([]host.Bot, error) {
	return d.session.Bots(ctx, revision, input)
}
func (d *Desktop) BotRoomTurn(ctx context.Context, revision int, req host.BotRoomRequest) (host.BotRoomResult, error) {
	return d.session.BotRoomTurn(ctx, revision, req)
}
func (d *Desktop) CheckUpdate(ctx context.Context) (host.UpdateInfo, error) {
	return d.session.CheckUpdate(ctx, appVersion)
}
func (d *Desktop) ConfigureTools(ctx context.Context, revision int, action, locale string) (host.State, error) {
	return d.session.ConfigureTools(ctx, revision, action, locale)
}
func (d *Desktop) ConfigureACP(ctx context.Context, revision int, locale string, remove bool) (host.State, error) {
	return d.session.External(ctx, revision, locale, remove)
}
func (d *Desktop) Turn(ctx context.Context, revision int, question, locale string, patch bool, references []host.FileReference, images []host.ImageAttachment, activePath, requestID string, events *window.Stream[host.TurnEvent]) (host.State, error) {
	return d.session.Send(ctx, host.TurnRequest{RequestID: requestID, Revision: revision, Question: question, Locale: locale, Patch: patch, References: references, Images: images, ActivePath: activePath}, events.Send)
}
func (d *Desktop) RetryTurn(ctx context.Context, revision, index int, locale, requestID string, events *window.Stream[host.TurnEvent]) (host.State, error) {
	return d.session.Retry(ctx, revision, index, locale, requestID, events.Send)
}
func (d *Desktop) ReferenceSizes(ctx context.Context, revision int, refs []host.FileReference) ([]int, error) {
	return d.session.ReferenceSizes(ctx, revision, refs)
}
func (d *Desktop) ProjectFiles(ctx context.Context, revision int, q host.FileQuery) (host.FilePage, error) {
	return d.session.ProjectFiles(ctx, revision, q)
}
func (d *Desktop) ProjectFile(revision int, path string) (host.ProjectFile, error) {
	return d.session.ProjectFile(revision, path)
}
func (d *Desktop) PreviewFile(revision int, edit host.FileEdit) (host.Comparison, error) {
	return d.session.PreviewFile(revision, edit)
}
func (d *Desktop) SaveFile(ctx context.Context, revision int, edit host.FileEdit) (host.State, error) {
	return d.session.SaveFile(ctx, revision, edit)
}
func (d *Desktop) Changes(ctx context.Context, revision int) (host.Changes, error) {
	return d.session.Changes(ctx, revision)
}
func (d *Desktop) UndoWrites(ctx context.Context, revision int, id string) (host.State, error) {
	return d.session.UndoWrites(ctx, revision, id)
}
func (d *Desktop) GitSummary(ctx context.Context, revision int) (host.GitSummary, error) {
	return d.session.GitSummary(ctx, revision)
}
func (d *Desktop) GitLog(ctx context.Context, revision int) ([]host.GitCommit, error) {
	return d.session.GitLog(ctx, revision)
}
func (d *Desktop) GitCommit(ctx context.Context, revision int, id string) (host.GitCommitDetail, error) {
	return d.session.GitCommit(ctx, revision, id)
}
func (d *Desktop) Inspect(ctx context.Context, revision int, path string) (host.Comparison, error) {
	return d.session.Inspect(ctx, revision, path)
}
func (d *Desktop) Preview(revision int, req host.PatchRequest) (host.Comparison, error) {
	return d.session.Preview(revision, req)
}
func (d *Desktop) Decide(ctx context.Context, revision int, req host.PatchRequest) (host.State, error) {
	return d.session.Decide(ctx, revision, req)
}
func (d *Desktop) Account(ctx context.Context, revision int, action, locale string) (host.State, error) {
	return d.session.Account(ctx, revision, action, locale)
}
func (d *Desktop) WebSearchCredential(ctx context.Context, revision int) (host.WebSearchCredential, error) {
	return d.session.WebSearchCredential(ctx, revision)
}
func (d *Desktop) SaveWebSearchCredential(ctx context.Context, revision int, key string) (host.WebSearchCredential, error) {
	return d.session.SaveWebSearchCredential(ctx, revision, key)
}
func (d *Desktop) RemoveWebSearchCredential(ctx context.Context, revision int) error {
	return d.session.RemoveWebSearchCredential(ctx, revision)
}
func (d *Desktop) CancelLogin(code string) bool { return d.session.CancelLogin(code) }
func (d *Desktop) Tasks(ctx context.Context, revision int, request host.TaskRequest) (host.TaskList, error) {
	return d.session.Tasks(ctx, revision, request)
}
func (d *Desktop) ParseTaskText(input string) agent.TaskDraft { return host.ParseTaskText(input) }
func (d *Desktop) PreviewSchedule(revision int, rule host.Schedule) ([]int64, error) {
	return d.session.PreviewSchedule(revision, rule)
}
func (d *Desktop) SearchChats(revision int, query string) ([]host.ChatHit, error) {
	return d.session.SearchChats(revision, query)
}
func (d *Desktop) WatchTasks(ctx context.Context, revision int, cursor string) (host.TaskIndex, error) {
	return d.session.WatchTasks(ctx, revision, cursor)
}
func (d *Desktop) RequestStatus(revision int, id string) (host.Receipt, error) {
	return d.session.RequestStatus(revision, id)
}
func (d *Desktop) RecoverTurn(id string) (host.State, error) {
	return d.session.RecoverTurn(id)
}

func (d *Desktop) TaskChanges(ctx context.Context, revision int, id string) (host.Changes, error) {
	return d.session.TaskChanges(ctx, revision, id)
}
func (d *Desktop) TaskInspect(ctx context.Context, revision int, id, path string) (host.Comparison, error) {
	return d.session.TaskInspect(ctx, revision, id, path)
}
func (d *Desktop) RevealTaskWorktree(ctx context.Context, revision int, id string) error {
	return d.session.RevealTaskWorktree(ctx, revision, id)
}
func (d *Desktop) Terminal(ctx context.Context, request host.TerminalRequest) (host.TerminalReply, error) {
	return d.session.Terminal(ctx, request)
}
func (d *Desktop) SaveSettings(ctx context.Context, revision int, settings host.UserSettings) (host.State, error) {
	return d.session.SaveSettings(ctx, revision, settings)
}
func (d *Desktop) SyncSettings(ctx context.Context, revision int) (host.State, error) {
	return d.session.SyncSettings(ctx, revision)
}
func (d *Desktop) ResetSettings(ctx context.Context, revision int, locale string) (host.State, error) {
	return d.session.ResetSettings(ctx, revision, locale)
}
func (d *Desktop) ImportSettings(ctx context.Context, revision int, raw string) (host.State, error) {
	return d.session.ImportSettings(ctx, revision, raw)
}
func (d *Desktop) DataSummary(ctx context.Context, revision int) (host.DataSummary, error) {
	return d.session.DataSummary(ctx, revision)
}
func (d *Desktop) ClearCompletedTasks(ctx context.Context, revision int, locale string) (host.State, error) {
	return d.session.ClearCompletedTasks(ctx, revision, locale)
}
func (d *Desktop) OpenAccountPortal(revision int, tab string) error {
	return d.session.OpenAccountPortal(revision, tab)
}
func (d *Desktop) Stop(runID string) bool { return d.session.Stop(runID) }
func (d *Desktop) Steer(ctx context.Context, runID, text string) (bool, error) {
	return d.session.Steer(ctx, runID, text)
}

// windowOptions is the one window Kipivo opens. It hides the title bar, draws
// the window controls inside the page and keeps the inspector off.
func windowOptions() window.Options {
	return window.Options{
		Title: appName, Icon: nativeui.AppIcon(), Width: 1136, Height: 764, MinWidth: 660, MinHeight: 520,
		InsetTitleBar: runtime.GOOS == "darwin", TitleBarHeight: 50, InsetX: 18, InsetY: 18,
		Background: "#faf9f6",
	}
}

func run(runtime host.Runtime, dialogs host.Dialogs, onWindow func(window.App, window.Window)) error {
	site, err := fs.Sub(assets, "embed/app")
	if err != nil {
		return err
	}
	app := window.New(devPort)
	app.Name(appName)
	app.Version(appVersion)
	if err := app.Assets(site); err != nil {
		return err
	}
	runtime.UseCoreWS = true
	session := desktop.NewSession(runtime, dialogs)
	defer session.Close()
	app.Bind(&Desktop{session: session})
	app.Ready(func() {
		w, err := app.Open(windowOptions())
		if err != nil {
			app.Quit()
			return
		}
		w.RefuseNavigation()
		if err := w.Load("/"); err != nil {
			app.Quit()
			return
		}
		if onWindow != nil {
			onWindow(app, w)
		} else {
			attachTray(app, w, session)
		}
	})
	return app.Run()
}

func main() {
	// Verify the packaged defaults before profile access or WebView initialization.
	if len(os.Args) >= 2 && os.Args[1] == "--verify-production" {
		if devPort != "" || !window.CheckProductionBuild() {
			fmt.Fprintln(os.Stderr, "Expected a production desktop build without a development port.")
			os.Exit(1)
		}
		r, err := host.Discover()
		if err != nil || r.Site == "" || len(os.Args) > 3 || (len(os.Args) == 3 && r.Site != os.Args[2]) {
			fmt.Fprintln(os.Stderr, "Unexpected desktop login origin.")
			os.Exit(1)
		}
		fmt.Println(appName, appVersion, "production")
		return
	}
	r, err := host.Discover()
	if len(os.Args) == 2 && os.Args[1] == host.ServiceFlag {
		if err != nil || r.RunService(context.Background()) != nil {
			os.Exit(1)
		}
		return
	}
	if err != nil || run(r, host.Dialogs{Pick: pick, Confirm: confirm, Browse: native.OpenExternal, Reveal: native.RevealItem, Trash: native.TrashItem}, nil) != nil {
		fmt.Fprintln(os.Stderr, i18n.ForNative(i18n.Environment(os.Getenv)).StartFailed)
		os.Exit(1)
	}
}
