// Package host owns desktop permissions, chat state and all native processes.
// Only the named operations of the desktop bridge are exposed to the page.
package host

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"kipivo/internal/agent"
	"kipivo/internal/corews"
)

var (
	errAccess  = errors.New("ACCESS_REQUIRED")
	errBusy    = errors.New("BUSY")
	errGone    = errors.New("SESSION_CHANGED")
	errProject = errors.New("PROJECT_UNAVAILABLE")
	errConfig  = errors.New("KIPIVO_CONFIG")
	errInvalid = errors.New("INVALID_INPUT")
	errStopped = agent.ErrStopped
	errCLI     = agent.ErrCLI
	errLimit   = agent.ErrLimit
	errACP     = errors.New("ACP_FAILED")
	errWorker  = agent.ErrWorker
	errRuntime = errors.New("RUNTIME_MISSING")
)

// The release linker sets the public login origin. Development uses the local web server.
var packagedSite string

type Runtime struct {
	Site                               string
	Core, Profile, External, Codex, Pi string
	UseCoreWS                          bool
	webSearchDisabled                  bool
	terminalProfile                    string
	serving                            bool // the supervisor and its queue must never dial themselves
	reader                             *specialistReader
	ws                                 *corews.Client
	mcp                                *mcpBridge
}

// TerminalRuntime only trusts helpers installed beside this executable.
// Never resolve the agent from a project directory or the user's PATH.
func TerminalRuntime(profile string) (Runtime, error) {
	exe, err := os.Executable()
	if err != nil || !filepath.IsAbs(exe) {
		return Runtime{}, errRuntime
	}
	exe, err = filepath.EvalSymlinks(exe)
	if err != nil {
		return Runtime{}, errRuntime
	}
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return Runtime{}, errConfig
	}
	var name string
	switch profile {
	case "dev":
		name = "development"
	case "prod":
		name = "desktop"
		if runtime.GOOS == "linux" {
			name = "cli"
		}
	default:
		return Runtime{}, errInvalid
	}
	r := runtimeTools(filepath.Join(filepath.Dir(exe), "Helpers"))
	r.terminalProfile = profile
	r.Profile = filepath.Join(home, ".kipivo", name)
	return r, nil
}

func Discover() (Runtime, error) {
	exe, err := os.Executable()
	if err != nil {
		return Runtime{}, errRuntime
	}
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return Runtime{}, errRuntime
	}
	contents := filepath.Dir(filepath.Dir(exe))
	var r Runtime
	if runtime.GOOS == "windows" && packagedSite != "" {
		r = Bundle(filepath.Dir(exe))
		r.Profile = filepath.Join(home, ".kipivo", "desktop")
		r.Site = siteOrigin(packagedSite, false)
	} else if filepath.Base(contents) == "Contents" && filepath.Base(filepath.Dir(exe)) == "MacOS" {
		r = Bundle(filepath.Dir(contents))
		r.Profile = filepath.Join(home, ".kipivo", "desktop")
		r.Site = siteOrigin(packagedSite, false)
	} else {
		dir, err := os.Getwd()
		if err != nil {
			return r, errRuntime
		}
		r = runtimeTools(filepath.Join(dir, ".cache", "runtime"))
		r.Profile = filepath.Join(home, ".kipivo", "development")
		r.Site = "http://127.0.0.1:3100"
	}
	if site := os.Getenv("APP_URL"); site != "" {
		r.Site = site
	}
	r.External = os.Getenv("ACP_BIN")
	r.Codex = os.Getenv("CODEX_BIN")
	r.Pi = os.Getenv("PI_BIN")
	if enabled, set := os.LookupEnv("WEB_SEARCH_ENABLED"); set {
		r.webSearchDisabled = enabled != "true"
	}
	return r, nil
}

func runtimeTools(dir string) Runtime {
	return Runtime{
		Core: filepath.Join(dir, "kipivo-core"+exeSuffix),
	}
}

// Bundle resolves private helpers relative to a relocated desktop application.
func Bundle(path string) Runtime {
	if runtime.GOOS == "windows" {
		return runtimeTools(filepath.Join(path, "Helpers"))
	}
	return runtimeTools(filepath.Join(path, "Contents", "Helpers"))
}

type identity struct {
	path  string
	info  os.FileInfo
	entry string // Original command path, including any package-manager symlink.
}

func (i identity) valid() bool {
	p, err := filepath.EvalSymlinks(i.path)
	if err != nil || p != i.path || i.info == nil {
		return false
	}
	info, err := os.Stat(p)
	return err == nil && os.SameFile(info, i.info)
}
func external(path string) identity {
	if !filepath.IsAbs(path) {
		return identity{}
	}
	p, err := filepath.EvalSymlinks(path)
	if err != nil || !executable(p) {
		return identity{}
	}
	info, err := os.Stat(p)
	if err != nil {
		return identity{}
	}
	return identity{path: p, info: info, entry: path}
}
func project(path, profile string) (identity, error) {
	if !filepath.IsAbs(path) {
		return identity{}, errProject
	}
	root, err := filepath.EvalSymlinks(path)
	if err != nil || filepath.Dir(root) == root || strings.ContainsAny(root, "\r\n\t") {
		return identity{}, errProject
	}
	profileRoot, err := filepath.EvalSymlinks(filepath.Dir(profile))
	if err != nil {
		return identity{}, errProject
	}
	a, b := strings.ToLower(filepath.ToSlash(root))+"/", strings.ToLower(filepath.ToSlash(profileRoot))+"/"
	if strings.HasPrefix(a, b) || strings.HasPrefix(b, a) {
		return identity{}, errProject
	}
	for _, part := range strings.Split(a, "/") {
		switch part {
		case ".kipivo", ".kipivo-dev", ".kipivo-mygo", ".pi", ".git", ".codex", ".ssh", ".aws", ".agents", ".env":
			return identity{}, errProject
		}
	}
	info, err := os.Stat(root)
	if err != nil || !info.IsDir() {
		return identity{}, errProject
	}
	return identity{path: root, info: info}, nil
}

// Reject excess output at the reader. A noisy child cannot grow a buffer
// indefinitely or keep the app blocked writing diagnostics.
type bounded struct {
	bytes.Buffer
	limit    int
	overflow bool
}

func (b *bounded) Write(p []byte) (int, error) {
	remaining := b.limit - b.Len()
	if len(p) > remaining {
		b.overflow = true
		if remaining > 0 {
			_, _ = b.Buffer.Write(p[:remaining])
		}
		return remaining, io.ErrShortBuffer
	}
	return b.Buffer.Write(p)
}

// Hide bytes.Buffer.ReadFrom so os/exec's copy always calls the bounded Write.
type writerOnly struct{ io.Writer }

func command(ctx context.Context, dir string, env []string, bin string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Dir = dir
	cmd.Env = env
	groupProcess(cmd)
	cmd.Cancel = func() error { return killGroup(cmd.Process) }
	cmd.WaitDelay = 2 * time.Second
	return cmd
}
func output(cmd *exec.Cmd, input []byte, limit int) ([]byte, bool, error) {
	out := &bounded{limit: limit}
	cmd.Stdout = writerOnly{out}
	cmd.Stdin = bytes.NewReader(input)
	err := cmd.Run()
	return out.Bytes(), out.overflow, err
}

type Profile struct {
	ID               string   `json:"id"`
	Name             string   `json:"name"`
	Model            string   `json:"model"`
	BaseURL          string   `json:"baseUrl"`
	ContextWindow    int      `json:"contextWindow"`
	HasKey           bool     `json:"hasKey"`
	API              string   `json:"api,omitempty"`
	ReasoningEffort  string   `json:"reasoningEffort,omitempty"`
	FallbackIDs      []string `json:"fallbackIds,omitempty"`
	DisableWebSearch bool     `json:"disableWebSearch,omitempty"`
	DirectWebSearch  bool     `json:"directWebSearch,omitempty"`
}
type ProviderInput struct {
	Type             string   `json:"type"`
	ID               string   `json:"id,omitempty"`
	Name             string   `json:"name"`
	Model            string   `json:"model"`
	BaseURL          string   `json:"baseUrl"`
	ContextWindow    int      `json:"contextWindow"`
	Key              string   `json:"apiKey"`
	API              string   `json:"api,omitempty"`
	ReasoningEffort  string   `json:"reasoningEffort,omitempty"`
	FallbackIDs      []string `json:"fallbackIds,omitempty"`
	DisableWebSearch bool     `json:"disableWebSearch,omitempty"`
}
type ProviderProbeResult struct {
	OK        bool `json:"ok"`
	LatencyMs int  `json:"latencyMs"`
}

func (r Runtime) config(_ context.Context, input ProviderInput) ([]Profile, error) {
	// Creation, edits, probes and credentials always stay at the caller.
	if input.Type == "list" {
		return r.publicModels()
	}
	return r.manageProviders(input)
}

func (r Runtime) testProvider(ctx context.Context, input ProviderInput) (ProviderProbeResult, error) {
	return r.probeRust(ctx, input)
}
