package host

import (
	"path/filepath"
	"slices"
)

// workspace owns one revision of the current account's local conversation state.
// Published messages and profiles stay read-only. Edits replace affected slices.
type workspace struct {
	version, next    int
	folder           identity
	sources          agentSources
	chats            []*conversation
	current          *conversation
	history          history
	permissions      access
	externalApproved bool
	diff             diffCounter
	settings         UserSettings
	settingsSync     string
}

func newWorkspace(r Runtime) workspace {
	return workspace{
		version:      1,
		diff:         diffCount,
		sources:      newAgentSources(r),
		settings:     defaultUserSettings(),
		settingsSync: "local",
	}
}

func (w *workspace) defaultSourceID() string {
	if preferred := w.settings.DefaultSource; preferred != "" && w.sources.label(preferred) != "" {
		return preferred
	}
	return w.sources.defaultID()
}

type State struct {
	PromptLimits      PromptLimits    `json:"promptLimits"`
	Account           AccountInfo     `json:"account"`
	Settings          UserSettings    `json:"settings"`
	SettingsSync      string          `json:"settingsSync"`
	Shells            []ShellOption   `json:"shells"`
	Codex             string          `json:"codex"`
	Pi                string          `json:"pi"`
	History           bool            `json:"history"`
	HistoryError      bool            `json:"historyError"`
	WebSearchDisabled bool            `json:"webSearchDisabled,omitempty"`
	Recent            []RecentProject `json:"recent"`
	Revision          int             `json:"revision"`
	Project           string          `json:"project"`
	ProjectID         string          `json:"projectId"`
	Profiles          []Profile       `json:"profiles"`
	External          string          `json:"external"`
	AllowWrite        bool            `json:"allowWrite"`
	BrowserHost       string          `json:"browserHost"`
	Diff              bool            `json:"diff"`
	Chats             []Chat          `json:"chats"`
	Active            Chat            `json:"active"`
	Messages          []Exchange      `json:"messages"`
	Usage             Event           `json:"usage"`
	LastWrite         *WriteBatch     `json:"lastWrite,omitempty"`
}

func (w *workspace) snapshot(account AccountInfo) State {
	s := State{
		PromptLimits: promptLimits,
		Revision:     w.version, Active: w.current.Chat,
		Settings:     w.settings,
		SettingsSync: w.settingsSync,
		Shells:       availableShells(),
		Messages:     slices.Clip(w.current.messages),
		Usage:        w.current.usage, Diff: w.diff != nil, AllowWrite: w.permissions.write,
		BrowserHost: w.permissions.browser,
	}
	w.sources.publish(&s)
	s.Account = account
	s.Recent = w.history.recent(w.folder.key())
	s.History = w.history.enabled
	s.HistoryError = w.history.failed
	if w.folder.path != "" {
		s.Project = filepath.Base(w.folder.path)
		s.ProjectID = w.folder.key()
	}
	for _, c := range w.chats {
		s.Chats = append(s.Chats, c.Chat)
	}
	return s
}

func (w *workspace) activate(folder identity) {
	source := w.preferredSource()
	w.chats = nil
	w.folder = folder
	w.restoreChats(w.history.chatsFor(folder.reference()))
	w.startChat(source)
}

func (w *workspace) clearProject() {
	w.chats = nil
	w.current = nil
	w.folder = identity{}
	w.history = history{}
}

func (w *workspace) revoke() {
	w.permissions = access{}
	w.externalApproved = false
}
