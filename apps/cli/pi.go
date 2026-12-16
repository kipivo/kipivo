package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/skills"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
	"kipivo.local/kipivo/internal/tools"
)

// runPi is intentionally independent of desktop accounts and profile locks.
// Prompts come from stdin, credentials from the environment, never argv.
func runPi(ctx context.Context, args []string, in io.Reader, out, stderr io.Writer) int {
	fs := flag.NewFlagSet("pi", flag.ContinueOnError)
	fs.SetOutput(stderr)
	model := fs.String("model", "", "OpenAI-compatible model ID")
	endpoint := fs.String("endpoint", "https://api.openai.com/v1", "HTTPS API base or local loopback URL")
	skill := fs.String("skill", "", "Path to a trusted skill directory, SKILL.md or .skill.json")
	template := fs.String("prompt-template", "", "Path to a Pi Markdown prompt template")
	listSkills := fs.Bool("list-skills", false, "List built-in and local Pi skills")
	listPrompts := fs.Bool("list-prompts", false, "List built-in and local Pi prompt templates")
	project := fs.String("project", "", "Include a trusted project directory when listing resources")
	web := fs.Bool("web", true, "Enable public web tools for tool-capable models (disable with -web=false)")
	fixture := fs.Bool("fixture", false, "Verify Pi offline with a deterministic response")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if (*listSkills || *listPrompts) && fs.NArg() == 0 && *skill == "" && *template == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return 1
		}
		if *project != "" {
			*project, err = filepath.Abs(*project)
			if err != nil {
				return 1
			}
		}
		entries := []skills.Candidate{}
		for _, file := range skills.Defaults() {
			info, _, err := skills.Parse(skills.Package{Files: []skills.File{file}})
			if err != nil {
				return 1
			}
			info.Builtin = true
			entries = append(entries, skills.Candidate{Origin: "builtin", Info: info})
		}
		entries = append(entries, skills.Discover(home, *project)...)
		selected := []skills.Candidate{}
		for _, e := range entries {
			if e.Info.Template && *listPrompts || !e.Info.Template && *listSkills {
				selected = append(selected, e)
			}
		}
		if json.NewEncoder(out).Encode(selected) != nil {
			return 1
		}
		return 0
	}
	if *skill != "" && *template != "" || *listSkills || *listPrompts || *project != "" {
		fmt.Fprintln(stderr, "Choose a single resource to run, or list resources with optional -project.")
		return 2
	}
	if fs.NArg() != 0 || (!*fixture && strings.TrimSpace(*model) == "") {
		fmt.Fprintln(stderr, "Provide -model or -fixture and pipe the prompt on stdin.")
		return 2
	}
	var adapter provider.Adapter
	if *fixture {
		*model = provider.FixtureModelID
		adapter = provider.NewFixtureAdapter("", provider.WithFixtureChunks("Pi is ready (offline fixture)."))
	} else {
		if parsePiEndpoint(*endpoint) == nil {
			fmt.Fprintln(stderr, "Expected HTTPS or a loopback HTTP endpoint.")
			return 2
		}
		secrets := provider.NewMemoryCredentialStore()
		key := os.Getenv("KIPIVO_PI_API_KEY")
		if strings.TrimSpace(key) == "" {
			fmt.Fprintln(stderr, "Set KIPIVO_PI_API_KEY for the selected endpoint.")
			return 2
		}
		if err := secrets.Put(ctx, "cli", key); err != nil {
			return 1
		}
		cfg := provider.OpenAIConfig{ID: "cli", Endpoint: *endpoint, CredentialRef: "cli", Credentials: secrets}
		if *web {
			spec, err := provider.NewOpenAIAdapter(cfg).ResolveModel(ctx, *model)
			if err != nil {
				return 1
			}
			spec.Capabilities.ToolCalls = true
			spec.CapabilityRevision = "cli-web"
			cfg.Models = []provider.ModelSpec{spec}
		}
		adapter = provider.NewOpenAIAdapter(cfg)
	}
	if err := promptPi(ctx, adapter, *model, *skill, *template, in, out); err != nil {
		var failure *cliFailure
		if errors.As(err, &failure) {
			fmt.Fprintln(stderr, failure.message)
		} else {
			fmt.Fprintln(stderr, "Pi run failed. Check the model, credentials and context length.")
		}
		return 1
	}
	return 0
}

func parsePiEndpoint(endpoint string) *url.URL {
	u, err := url.Parse(endpoint)
	if err != nil || u.Hostname() == "" || u.User != nil || strings.ContainsAny(endpoint, "?#") {
		return nil
	}
	loopback := u.Hostname() == "127.0.0.1" || u.Hostname() == "::1"
	if u.Scheme != "https" && !(u.Scheme == "http" && loopback) {
		return nil
	}
	return u
}

type cliFailure struct{ message string }

func (e *cliFailure) Error() string { return e.message }

func promptPi(ctx context.Context, adapter provider.Adapter, model, skillPath, templatePath string, in io.Reader, out io.Writer) error {
	raw, err := io.ReadAll(io.LimitReader(in, 65537))
	if err != nil || len(raw) > 65536 || strings.TrimSpace(string(raw)) == "" {
		return &cliFailure{"Expected a nonempty prompt up to 64 KiB."}
	}
	dir, err := os.MkdirTemp("", "kipivo-pi-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	store, err := sqlite.Open(ctx, dir)
	if err != nil {
		return err
	}
	defer store.Close()
	conv, err := chat.NewService(store).CreateConversation(ctx, chat.CreateInput{Title: "CLI"})
	if err != nil {
		return err
	}
	prompt := string(raw)
	if skillPath != "" || templatePath != "" {
		invalid := &cliFailure{"Cannot load Pi resource. Check its name, format, size and file paths."}
		if templatePath != "" {
			skillPath = templatePath
		}
		pkg, err := skills.LoadPath(skillPath, templatePath != "")
		if err != nil {
			return invalid
		}
		meta, _, err := skills.Parse(pkg)
		if err != nil {
			return invalid
		}
		// The standalone database is disposable. Explicit input may shadow a
		// bundled command here without changing the user's desktop profile.
		list, err := store.Skills().List(ctx, conv.BotID)
		if err != nil {
			return err
		}
		previous := ""
		for _, s := range list {
			if s.Name == meta.Name {
				previous = s.Version
			}
		}
		info, err := store.Skills().Install(ctx, pkg, previous)
		if err != nil || store.Skills().Bind(ctx, conv.BotID, info.Name, info.Version, true, false) != nil {
			return invalid
		}
		prefix := "/skill:"
		if info.Template {
			prefix = "/"
		}
		prompt = prefix + info.Name + " " + prompt
	}
	mgr := agent.NewManager(store, adapter)
	if adapter.ID() != provider.FixtureProviderID {
		mgr.SetToolRuntime(tools.NewDefaultRegistry(nil), permissions.NewEvaluator(store.GrantStore()), tools.NewLiveWebExecutor(os.Getenv("KIPIVO_SEARCH_ENDPOINT"), nil))
	}
	defer mgr.Shutdown(context.Background())
	run, err := mgr.StartRun(ctx, agent.StartRunInput{ClientRequestID: "local", ConversationID: conv.ID, ExpectedRevision: conv.SelectionRevision, Intent: agent.IntentSend, Content: prompt, ProviderID: adapter.ID(), ModelID: model})
	if err != nil {
		return err
	}
	sub, err := mgr.WatchRun(ctx, run, 0)
	if err != nil {
		return err
	}
	defer sub.Close()
	for event := range sub.Events() {
		switch event.Kind {
		case storage.EventMessageAppended:
			var item struct{ Delta string }
			if err := json.Unmarshal(event.Payload, &item); err != nil {
				return err
			}
			if _, err := io.WriteString(out, item.Delta); err != nil {
				return err
			}
		case storage.EventRunCompleted:
			_, err := fmt.Fprintln(out)
			return err
		}
	}
	return errors.New("incomplete Pi run")
}
