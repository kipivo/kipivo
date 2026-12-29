package host

import (
	"context"
	"path/filepath"
	"slices"

	"kipivo/internal/agent"
)

const (
	sourceCodex    = "codex"
	sourcePiCLI    = "pi"
	sourceACP      = "acp"
	sourceDetached = "detached"
)

type modelProfiles []Profile

func (profiles modelProfiles) find(id string) (Profile, bool) {
	for _, p := range profiles {
		if p.ID == id {
			return p, true
		}
	}
	return Profile{}, false
}

// External executables and built-in model profiles share the WebView selector.
// Only model profiles are eligible for provider edits and detached tasks.
type agentSources struct {
	programs map[string]identity
	profiles modelProfiles
}

func newAgentSources(r Runtime) agentSources {
	if r.terminalProfile != "" {
		return agentSources{}
	}
	programs := make(map[string]identity)
	for _, driver := range externalDrivers {
		programs[driver.id] = r.loadProgram(driver.id)
	}
	return agentSources{programs: programs}
}

func (s agentSources) label(id string) string {
	if program := s.programs[id]; program.trusted() {
		if name := driverFor(id).name; name != "" {
			return name
		}
		return filepath.Base(program.path)
	}
	p, _ := s.profiles.find(id)
	return p.Name
}

func (s agentSources) defaultID() string {
	if len(s.profiles) > 0 {
		return s.profiles[0].ID
	}
	for _, driver := range externalDrivers {
		if s.label(driver.id) != "" {
			return driver.id
		}
	}
	return ""
}

func (s agentSources) accepts(req ProviderInput) bool {
	if req.Type != "save" && req.Type != "remove" {
		return false
	}
	if req.ID == "" {
		return req.Type == "save"
	}
	return !externalSource(req.ID) && s.label(req.ID) != ""
}

func (s agentSources) publish(state *State) {
	state.Profiles = slices.Clip(s.profiles)
	state.External = s.label(sourceACP)
	if program := s.programs[sourceCodex]; program.trusted() {
		state.Codex = filepath.Base(program.path)
	}
	if program := s.programs[sourcePiCLI]; program.trusted() {
		state.Pi = filepath.Base(program.path)
	}
}

// A session can serve multiple prompts. Pass the current grants, credentials
// and undo batch with each call, independent of the subprocess lifetime.
type sessionPrompt = agent.Prompt[job]
type session = agent.Session[job]

type access struct {
	write   bool
	browser string
}

// Apply the same policy when requesting a patch and when parsing a reply.
func (a access) canPropose(source string) bool { return !a.write && driverFor(source).review }

type job struct {
	runtime           Runtime
	folder, program   identity
	source            string
	owner             string
	chatID            int
	allowWebSearch    bool
	accountSite       issuer
	accountToken      string
	images            []ImageAttachment
	background        bool
	task              *savedTask
	rights            access
	diff              diffCounter
	writeBatch        *WriteBatch
	instructions      string
	contextTerms      []string
	commandTerms      []string
	commandSearchDirs []string
	contextPath       string
	onSteer           func(func(context.Context, string) (bool, error))
	// An external agent asks the user through the same native prompts the host
	// uses for its own actions.
	dialogs Dialogs
	locale  string
}
